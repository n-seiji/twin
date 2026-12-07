import type { AskGroup } from '../shared/ask-group';
import type { RunState, Ticket, TicketComment } from '../shared/types';
import { blockedBlock, optionCard, submitAnswer } from './answer-panel';
import {
  applyInOrder,
  summarizeApply,
  type ApplyProgress,
  type ItemState,
} from './bundle-apply';
import type { Consultation } from './consultation-queue';
import { el, errorText } from './dom';
import { needsTicketScreen, type Escalation } from './escalation-view';
import { stageNow } from './home';
import { track } from './track-view';

/**
 * ホームに 1 つだけ出す相談のカード。チケットの画面の答え方（選択肢のカード、answerTicket 1 本）をそのまま使う。
 * まとめた相談の答えは、チケットごとに、そのチケット自身の確認へ 1 件ずつ送る。値は必ず textContent で入れる
 */

/** 読み込んだ相談の中身（チケットごと） */
export interface ConsultDetail {
  escalation: TicketComment;
  parsed: Escalation;
}

export interface CardDeps {
  detailOf: (t: Ticket) => ConsultDetail | undefined;
  /** 中身を読む前の、見出し */
  headlineOf: (t: Ticket) => string | undefined;
  open: (id: string) => void;
  defer: (c: Consultation) => void;
  /** まとめから外すチケット（チェックを外したもの）を、単独の相談にする */
  leaveOut: (tickets: Ticket[]) => void;
  /** 状態が変わったので、ホームを描き直す */
  redraw: () => void;
  /** 実行が終わるのを待つ。終わったときの実行の状態を返す */
  waitIdle: () => Promise<RunState>;
  /** 一覧を読み直す */
  refresh: () => void;
}

// 描き直しで消さないよう、画面を開いているあいだだけ、ここに持つ
const unchecked = new Set<string>();
const picks = new Map<string, number>();
let applying: ApplyProgress[] | undefined;
let report: string[] | undefined;

const GROUP_TITLE: Record<AskGroup, (n: number) => string> = {
  merge: (n) => `${n} 件の PR をマージしてよいか`,
  permission: (n) => `${n} 件の操作を許可してよいか`,
  stuck: (n) => `${n} 件で分身が進められません`,
};

const ITEM_STATE_TEXT: Record<ItemState, string> = {
  waiting: '順番を待っています',
  running: '答えています',
  done: '答えました',
  failed: '答えられませんでした',
  untried: 'まだ答えていません',
};

/** チケット 1 件の細い行: 番号、題、段階の点と線、いまの段階 */
function ticketLine(
  t: Ticket,
  lead: Node | null,
  note: string | undefined,
): HTMLElement {
  return el(
    'li',
    { class: 'consult-ticket' },
    lead,
    el(
      'span',
      { class: 'consult-ticket-body' },
      el(
        'span',
        { class: 'consult-ticket-main' },
        el('span', { class: 'row-num' }, `#${t.number}`),
        el('span', { class: 'consult-ticket-title', title: t.title }, t.title),
      ),
      note ? el('span', { class: 'consult-ticket-note' }, note) : null,
    ),
    el(
      'span',
      { class: 'row-side' },
      track(t, 'waiting'),
      el('span', { class: 'row-stage' }, stageNow(t)),
    ),
  );
}

/** 答えている最中の表示。1 件ずつ送り、実行が終わるのを待つので、時間がかかることを言う */
function progressCard(progress: ApplyProgress[]): HTMLElement {
  return el(
    'section',
    { class: 'consult', 'aria-live': 'polite' },
    el('h3', { class: 'consult-title' }, '答えています'),
    el(
      'p',
      { class: 'consult-lead' },
      '1 件ずつ答えて、分身の続きの作業が終わるのを待ってから、次に進みます。',
    ),
    el(
      'ul',
      { class: 'consult-tickets' },
      ...progress.map((p) =>
        ticketLine(p.ticket, null, ITEM_STATE_TEXT[p.state]),
      ),
    ),
  );
}

/** さっきの答えの結果。失敗したものは相談に残っている */
export function reportNotice(redraw: () => void): HTMLElement | null {
  if (!report) return null;
  return el(
    'div',
    { class: 'consult-report', role: 'status' },
    ...report.map((line) => el('p', {}, line)),
    el(
      'button',
      {
        type: 'button',
        class: 'link',
        onclick: () => {
          report = undefined;
          redraw();
        },
      },
      '閉じる',
    ),
  );
}

export const isApplying = (): boolean => applying !== undefined;

export function consultationCard(
  c: Consultation | undefined,
  deps: CardDeps,
  canDefer: boolean,
): HTMLElement | null {
  if (applying) return progressCard(applying);
  if (!c) return null;

  const bundle = c.tickets.length > 1;
  const details = c.tickets.map((t) => deps.detailOf(t));
  const first = details[0];
  const parsed = first?.parsed;
  const key = c.id;

  // 答えられる選択肢（貼る欄や書く欄が要るものは、チケットを開いて答える）
  const options = (parsed?.options ?? []).filter((o) => !needsTicketScreen(o));
  const ticketOnly = (parsed?.options ?? []).filter(needsTicketScreen);
  const pickedNumber = picks.get(key);
  let selected = options.find((o) => o.number === pickedNumber);

  const submit = el('button', { type: 'button' }, '');
  const why = el('span', { class: 'muted' });
  const checkedTickets = () => c.tickets.filter((t) => !unchecked.has(t.id));

  const sync = () => {
    const n = checkedTickets().length;
    submit.textContent = !selected
      ? bundle
        ? '選んで答える'
        : '選んで送る'
      : bundle
        ? `${selected.number} を選んで ${n} 件に答える`
        : `${selected.number} を選んで送る`;
    const blocker = !selected
      ? '選択肢を選ぶと答えられます'
      : n === 0
        ? '答えるチケットを 1 件以上選んでください'
        : undefined;
    submit.disabled = Boolean(blocker);
    why.textContent = blocker ?? '';
  };

  const answer = () => {
    if (!selected || submit.disabled) return;
    const pick = selected;
    const chosen = checkedTickets();
    const left = c.tickets.filter((t) => unchecked.has(t.id));
    if (left.length) deps.leaveOut(left);
    for (const t of left) unchecked.delete(t.id);
    report = undefined;
    const items = chosen.map((t) => ({
      ticket: t,
      send: () => {
        const d = deps.detailOf(t);
        // そのチケット自身の確認と、その確認の中の同じ選択肢で答える（承認は、そのチケットの記録に結びつく）
        const own = d?.parsed.options.find(
          (o) => o.number === pick.number && o.text === pick.text,
        );
        if (!d || !own)
          return Promise.reject(
            new Error('いまの相談の選択肢と合わないので、答えませんでした'),
          );
        return submitAnswer(t, d.escalation, own);
      },
    }));
    applying = items.map((i) => ({ ticket: i.ticket, state: 'waiting' }));
    deps.redraw();
    void applyInOrder(items, deps.waitIdle, (p) => {
      applying = p;
      deps.redraw();
    })
      .then((p) => {
        picks.delete(key);
        report = p.every((i) => i.state === 'done')
          ? undefined
          : summarizeApply(p);
        applying = undefined;
        deps.redraw();
        deps.refresh();
      })
      .catch((e: unknown) => {
        report = [`答えている途中で止まりました: ${errorText(e)}`];
        applying = undefined;
        deps.redraw();
      });
  };
  submit.addEventListener('click', answer);

  const cards = options.map((o) =>
    optionCard(o, 'consult-pick', o === selected, () => {
      selected = o;
      picks.set(key, o.number);
      sync();
    }),
  );

  const title = bundle
    ? GROUP_TITLE[c.group](c.tickets.length)
    : parsed?.headline || deps.headlineOf(c.tickets[0]!) || c.tickets[0]!.title;

  // まとめた相談では、全部のチケットで同じ文のものだけ、共通の説明として出す
  const common = (pick: (e: Escalation) => string): string => {
    const texts = details.map((d) => (d ? pick(d.parsed).trim() : ''));
    return texts[0] && texts.every((x) => x === texts[0]) ? texts[0] : '';
  };
  const background = common((e) => e.background);
  const question = common((e) => e.question);
  const reason = common((e) => e.recommendedReason);

  const section = (label: string, body: string, cls: string) =>
    el(
      'section',
      { class: 'answer-section' },
      el('h4', { class: 'answer-label' }, label),
      el('p', { class: cls }, body),
    );

  const lines = c.tickets.map((t, i) => {
    const box = bundle
      ? el('input', {
          type: 'checkbox',
          'aria-label': `#${t.number} にも答える`,
          checked: !unchecked.has(t.id),
          onchange: (e: Event) => {
            if ((e.target as HTMLInputElement).checked) unchecked.delete(t.id);
            else unchecked.add(t.id);
            sync();
          },
        })
      : null;
    const headline = details[i]?.parsed.headline ?? deps.headlineOf(t);
    return ticketLine(
      t,
      box ? el('label', { class: 'consult-check' }, box) : null,
      bundle ? headline : undefined,
    );
  });

  sync();

  return el(
    'section',
    { class: 'consult' },
    el('p', { class: 'consult-why' }, c.why),
    el('h3', { class: 'consult-title' }, title),
    el('ul', { class: 'consult-tickets' }, ...lines),
    first ? null : el('p', { class: 'muted' }, '相談の中身を読み込んでいます…'),
    background ? section('背景', background, 'answer-background') : null,
    question && question !== title
      ? section('質問', question, 'answer-background')
      : null,
    !bundle && parsed?.blocked
      ? blockedBlock(parsed.blocked, first?.escalation.marker?.attrs.reason)
      : null,
    cards.length
      ? el(
          'div',
          {
            class: 'answer-options',
            role: 'radiogroup',
            'aria-label': '選択肢',
          },
          ...cards,
        )
      : null,
    ticketOnly.length
      ? el(
          'p',
          { class: 'muted' },
          `${ticketOnly.map((o) => `「${o.text}」`).join('')}は、チケットを開くと答えられます。`,
        )
      : null,
    reason
      ? section(
          options.some((o) => o.recommended)
            ? 'おすすめの理由'
            : 'おすすめを付けない理由',
          reason,
          'answer-reason',
        )
      : null,
    el(
      'div',
      { class: 'row consult-actions' },
      cards.length ? submit : null,
      canDefer
        ? el(
            'button',
            {
              type: 'button',
              class: 'secondary',
              onclick: () => deps.defer(c),
            },
            'あとで',
          )
        : null,
      bundle
        ? null
        : el(
            'button',
            {
              type: 'button',
              class: 'secondary',
              onclick: () => deps.open(c.tickets[0]!.id),
            },
            'チケットを開く',
          ),
      cards.length ? why : null,
    ),
    bundle
      ? el(
          'p',
          { class: 'muted consult-open' },
          '書いて答えたいときは、チケットを開きます: ',
          ...c.tickets.flatMap((t, i) => [
            i ? '、' : '',
            el(
              'button',
              {
                type: 'button',
                class: 'link',
                onclick: () => deps.open(t.id),
              },
              `#${t.number}`,
            ),
          ]),
        )
      : null,
  );
}
