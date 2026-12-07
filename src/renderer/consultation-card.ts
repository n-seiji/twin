import type { AskGroup } from '../shared/ask-group';
import type { Ticket, TicketDetail } from '../shared/types';
import {
  PERMIT_UNAVAILABLE,
  explanationBlock,
  offeredOptions,
  operationBlock,
  operationMode,
  optionCard,
  submitAnswer,
} from './answer-panel';
import {
  PERMIT_SUBMIT_LABEL,
  permitKey,
  permitSignature,
} from '../shared/permit';
import {
  SkipSend,
  applyInOrder,
  summarizeApply,
  type ApplyDeps,
  type ApplyProgress,
  type ItemState,
} from './bundle-apply';
import {
  checkSend,
  lineFacts,
  lineNotes,
  type ConsultDetail,
  type LineFacts,
} from './consultation-send';
import type { Consultation } from './consultation-queue';
import { recommendWords } from '../shared/escalation';
import { el, errorText } from './dom';
import {
  isPermitOption,
  needsTicketScreen,
  type Escalation,
} from './escalation-view';
import { stageNow } from './home';
import { openPrButton } from './open-pr-button';
import { track } from './track-view';

/**
 * ホームに 1 つだけ出す相談のカード。チケットの画面の答え方（選択肢のカード、answerTicket 1 本）をそのまま使う。
 * まとめた相談の答えは、チケットごとに、そのチケット自身の確認へ 1 件ずつ送る。値は必ず textContent で入れる
 */

export type { ConsultDetail };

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
  /** 答えを送る順番と、答えが始めた実行を待つ道具 */
  apply: ApplyDeps;
  /** 送る直前に、そのチケットを読み直す */
  reread: (t: Ticket) => Promise<TicketDetail>;
  /** 相談の中身を読めなかった理由（読めていれば undefined） */
  errorOf: (t: Ticket) => string | undefined;
  /** 一覧を読み直す */
  refresh: () => void;
}

// 描き直しで消さないよう、画面を開いているあいだだけ、ここに持つ。
// 相談ごとの状態（外したチェックと選んだ番号）は、いま出している相談のものだけ。相談のチケットが変われば（入れ替わる、更新される）捨てる
interface ConsultView {
  key: string;
  unchecked: Set<string>;
  pick?: number;
}
let view: ConsultView = { key: '', unchecked: new Set() };
const viewOf = (c: Consultation): ConsultView => {
  const key = c.tickets.map((t) => `${t.id}@${t.updatedAt}`).join(' ');
  if (view.key !== key) view = { key, unchecked: new Set() };
  return view;
};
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
  skipped: '答えませんでした（相談に残ります）',
  timeout: '実行がまだ終わっていません',
  untried: 'まだ答えていません',
};

/** チケット 1 件の細い行: 番号、題、段階の点と線、いまの段階 */
function ticketLine(
  t: Ticket,
  lead: Node | null,
  notes: (string | undefined)[],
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
      ...notes
        .filter((n): n is string => Boolean(n))
        .map((n) => el('span', { class: 'consult-ticket-note', title: n }, n)),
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
        ticketLine(p.ticket, null, [ITEM_STATE_TEXT[p.state]]),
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
  const state = viewOf(c);
  const facts: LineFacts[] = lineFacts(c.group, details);

  // 答えられる選択肢（貼る欄や書く欄が要るものは、チケットを開いて答える）
  // 許可の選択肢は、コアの記録の裏付けがあるものだけ（文面だけ許可に見えるものは出さない）
  const { options: backed, hidden: permitHidden } = offeredOptions(
    parsed?.options ?? [],
    first?.permit,
    first?.escalation.id,
  );
  const options = backed.filter((o) => !needsTicketScreen(o));
  const ticketOnly = backed.filter(needsTicketScreen);
  const permitShown = options.some(isPermitOption);
  const requested = first?.escalation.marker?.attrs.requested === '1';
  let selected = options.find((o) => o.number === state.pick);

  const submit = el('button', { type: 'button' }, '');
  const why = el('span', { class: 'muted' });
  const checkedTickets = () =>
    c.tickets.filter((t) => !state.unchecked.has(t.id));

  const sync = () => {
    const n = checkedTickets().length;
    submit.textContent = !selected
      ? bundle
        ? '選んで答える'
        : '選んで送る'
      : isPermitOption(selected)
        ? bundle
          ? `${PERMIT_SUBMIT_LABEL}（${n} 件）`
          : PERMIT_SUBMIT_LABEL
        : bundle
          ? `${selected.number} を選んで ${n} 件に答える`
          : `${selected.number} を選んで送る`;
    // 選んでいないときの理由は、押せないボタンの名前（「選んで答える」）が言っている
    const blocker =
      selected && n === 0
        ? '答えるチケットを 1 件以上選んでください'
        : undefined;
    const unselected = !selected;
    submit.disabled = unselected || Boolean(blocker);
    why.textContent = blocker ?? '';
  };

  const answer = () => {
    // 答えている最中に、もう一度押されても、2 回目は送らない
    if (applying || !selected || submit.disabled) return;
    const pick = selected;
    const shown = {
      number: pick.number,
      text: pick.text,
      consequence: pick.consequence,
      needsInput: pick.needsInput,
    };
    const chosen = checkedTickets();
    // 許可は、最初に見せた操作と同じものを持つチケットにだけ（1 回の操作で、違う操作を許可しない）
    const seen = first?.permit ? permitSignature(first.permit) : undefined;
    const left = c.tickets.filter((t) => state.unchecked.has(t.id));
    if (left.length) deps.leaveOut(left);
    report = undefined;
    const items = chosen.map((t) => ({
      ticket: t,
      send: async () => {
        const read = deps.detailOf(t);
        if (!read)
          throw new SkipSend('相談の中身を読めていないので、答えませんでした');
        // 送る直前にそのチケットを読み直し、まだ本人の返答待ちで、読んだ確認と同じで、選択肢も見せたとおりのときだけ、
        // そのチケット自身の確認と、その確認の中の選択肢で答える（承認は、そのチケットの記録に結びつく）
        const isPermit = isPermitOption(pick);
        if (isPermit && (!read.permit || permitSignature(read.permit) !== seen))
          throw new SkipSend(
            '許可する操作が、見せたものと違うので、許可しませんでした',
          );
        const check = checkSend(
          read.escalation.id,
          {
            ...shown,
            ...(isPermit && read.permit
              ? { permitKey: permitKey(read.permit) }
              : {}),
          },
          await deps.reread(t),
        );
        if (!check.ok) throw new SkipSend(check.reason);
        return submitAnswer(
          t,
          check.escalation,
          check.option,
          '',
          '',
          check.permit,
        );
      },
    }));
    applying = items.map((i) => ({ ticket: i.ticket, state: 'waiting' }));
    view = { key: '', unchecked: new Set() };
    deps.redraw();
    void applyInOrder(items, deps.apply, (p) => {
      applying = p;
      deps.redraw();
    })
      .then((p) => {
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
      state.pick = o.number;
      sync();
    }),
  );

  // 題は、聞かれていることの全文（見出しは 30 文字で切れていて、何を聞かれているか分からないことがある）
  const title = bundle
    ? GROUP_TITLE[c.group](c.tickets.length)
    : parsed?.question.trim() ||
      parsed?.headline ||
      deps.headlineOf(c.tickets[0]!) ||
      c.tickets[0]!.title;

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
          checked: !state.unchecked.has(t.id),
          onchange: (e: Event) => {
            if ((e.target as HTMLInputElement).checked)
              state.unchecked.delete(t.id);
            else state.unchecked.add(t.id);
            sync();
          },
        })
      : null;
    const headline = details[i]?.parsed.headline ?? deps.headlineOf(t);
    const failure = details[i] ? undefined : deps.errorOf(t);
    return ticketLine(
      t,
      box ? el('label', { class: 'consult-check' }, box) : null,
      lineNotes(facts[i], { bundle, group: c.group, headline, failure }),
    );
  });

  sync();

  return el(
    'section',
    { class: 'consult' },
    el('p', { class: 'consult-why' }, c.why),
    el('h3', { class: 'consult-title', title }, title),
    el('ul', { class: 'consult-tickets' }, ...lines),
    first
      ? null
      : el(
          'p',
          { class: 'muted' },
          c.tickets.some((t) => deps.errorOf(t))
            ? '相談の中身を読めませんでした。チケットを開いて確かめてください'
            : '相談の中身を読み込んでいます…',
        ),
    !bundle && parsed?.explanations?.length
      ? explanationBlock(
          requested
            ? parsed.explanations.filter((x) => !x.note)
            : parsed.explanations,
          !requested,
        )
      : null,
    background && !requested
      ? section('背景', background, 'answer-background')
      : null,
    // 題が聞かれていることそのものなら、出さない。違うときだけ、見出しなしで
    question && question !== title
      ? el('p', { class: 'answer-background' }, question)
      : null,
    // 操作の全文は、選択肢のすぐ上に開いて出す（まとめた相談では、全件が同じ操作）
    bundle
      ? null
      : operationBlock({
          ...(first?.permit && permitShown ? { permit: first.permit } : {}),
          operations: first?.operations,
          blocked: parsed?.blocked,
          kind: first?.escalation.marker?.attrs.reason,
          mode: operationMode(first?.escalation.marker?.attrs),
        }),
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
    permitHidden ? el('p', { class: 'muted' }, PERMIT_UNAVAILABLE) : null,
    ticketOnly.length
      ? el(
          'p',
          { class: 'muted' },
          `${ticketOnly.map((o) => `「${o.text}」`).join('')}は、チケットを開くと答えられます。`,
        )
      : null,
    // 勧める案が無いときの「勧めない理由」は、決める助けにならないので出さない
    reason && options.some((o) => o.recommended)
      ? section(
          recommendWords(options.find((o) => o.recommended)?.recommendedBy)
            .reason,
          reason,
          'answer-reason',
        )
      : null,
    !bundle && first?.canOpenPullRequest
      ? openPrButton(c.tickets[0]!.id, deps.refresh, first.canOpenPullRequest)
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
