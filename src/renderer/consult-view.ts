import type { AskGroup } from '../shared/ask-group';
import { recommendWords } from '../shared/escalation';
import {
  PERMIT_SUBMIT_LABEL,
  isPermitOption,
  permitSignature,
} from '../shared/permit';
import { needsButton } from '../shared/reply-policy';
import {
  type PullRequest,
  type RunState,
  type Ticket,
  type TicketComment,
  type TicketDetail,
} from '../shared/types';
import {
  SkipSend,
  applyInOrder,
  summarizeApply,
  type ApplyDeps,
  type ApplyProgress,
  type ItemState,
} from './bundle-apply';
import { commentBody, pullRequestCard } from './body-view';
import {
  PERMIT_UNAVAILABLE,
  explanationBlock,
  lookAtList,
  offeredOptions,
  operationBlock,
  operationMode,
} from './consult-parts';
import type { Consultation } from './consultation-queue';
import {
  lineFacts,
  lineNotes,
  planSend,
  pullRequestOf,
  type ConsultDetail,
} from './consultation-send';
import { el, errorText } from './dom';
import {
  consultTitle,
  withoutRestated,
  type Escalation,
} from './escalation-view';
import { repoName, stageNow } from './home';
import { currentKinds } from './kinds';
import { kindMark } from './kind-mark';
import { kindName } from '../shared/definitions';
import { openPrButton } from './open-pr-button';
import { reviewEntryLabel } from './review-entry';
import type { Mark, ReplyFlow, ReplyTarget } from './reply-flow';
import { stripMarkers } from './run-view';
import { track } from './track-view';

/**
 * 相談 1 つの表示。ホームの会話とダイヤの右の面で同じものを使う。
 * 上から: 印と種類とチケット、題、決めるのに要ること（選択肢を言える形で。関所は操作の全文か PR と、確定のボタン）、背景。
 * 選択肢は文で選ぶので、ラジオもボタンも無い。ボタンが付くのは、言葉では実行しない選択肢（マージ、許可など）だけ。
 * まとめた相談の答えは、チケットごとに、そのチケット自身の確認へ 1 件ずつ送る。値は必ず textContent で入れる
 */

export type { ConsultDetail };

export interface ConsultDeps {
  detailOf: (t: Ticket) => ConsultDetail | undefined;
  /** 中身を読む前の、見出し */
  headlineOf: (t: Ticket) => string | undefined;
  /** 相談の種類（core の記録、無ければ確認の印）。文で選んでよい選択肢の判定に使う */
  reasonOf: (t: Ticket) => string | undefined;
  open: (id: string) => void;
  /** まとめから外すチケットを、単独の相談にする */
  leaveOut: (tickets: Ticket[]) => void;
  /** 状態が変わったので、描き直す */
  redraw: () => void;
  /** 答えを送る順番と、答えが始めた実行を待つ道具 */
  apply: ApplyDeps;
  /** 送る直前に、そのチケットを読み直す */
  reread: (t: Ticket) => Promise<TicketDetail>;
  /** 相談の中身を読めなかった理由（読めていれば undefined） */
  errorOf: (t: Ticket) => string | undefined;
  /** 一覧を読み直す */
  refresh: () => void;
  flow: ReplyFlow;
  /** 「PR を見る」画面を開く（マージの確認の PR の隣） */
  openReview: (id: string) => void;
}

// 描き直しで消さないよう、画面を開いているあいだだけ、ここに持つ。
// 相談ごとの状態（外したチェック）は、いま出している相談のものだけ。相談のチケットが変われば（入れ替わる、更新される）捨てる
interface ConsultState {
  key: string;
  unchecked: Set<string>;
}
let state: ConsultState = { key: '', unchecked: new Set() };
const stateOf = (key: string): ConsultState => {
  if (state.key !== key) state = { key, unchecked: new Set() };
  return state;
};
let applying: ApplyProgress[] | undefined;
/** さっきの答えの結果の文と、その答えに含まれていたチケット */
let report: { lines: string[]; ticketIds: Set<string> } | undefined;

export const isApplying = (): boolean => applying !== undefined;

/** 関所の印はマージと許可。分身の判断は、それ以外（路線図の印と同じ分け方） */
export const markOf = (group: AskGroup): Mark =>
  group === 'stuck' ? 'judgement' : 'gate';

/** 相談の中に PR を出すのは、マージの確認だけ。ほかの相談では、チケットの面が PR を出す */
export const showsPullRequests = (group: AskGroup): boolean =>
  group === 'merge';

const KIND_WORDS: Record<AskGroup, string> = {
  merge: 'マージの確認',
  permission: '許可の確認',
  stuck: '分身の判断',
};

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

/** 相談の鍵。チケットの id と、そのチケットの確認のコメントの id。確認が新しくなれば別の相談 */
export const ticketKey = (t: Ticket, escalation: TicketComment): string =>
  `${t.id}@${escalation.id}`;

/** 相談の題は、聞かれていることの全文（見出しは 30 文字で切れていて、何を聞かれているかが分からないことがある） */
function titleOf(c: Consultation, deps: ConsultDeps): string {
  if (c.tickets.length > 1) return GROUP_TITLE[c.group](c.tickets.length);
  const t = c.tickets[0]!;
  const parsed = deps.detailOf(t)?.parsed;
  return consultTitle(
    parsed?.question,
    parsed?.headline || deps.headlineOf(t),
    t.title,
  );
}

/** 打った文の宛先。中身をまだ読めていない相談には無い */
export function replyTarget(
  c: Consultation,
  deps: ConsultDeps,
): ReplyTarget | undefined {
  const details = c.tickets.map((t) => deps.detailOf(t));
  if (details.some((d) => !d)) return undefined;
  return {
    key: c.tickets
      .map((t, i) => ticketKey(t, details[i]!.escalation))
      .join(' '),
    ticketId: c.tickets[0]!.id,
    consultationId: details[0]!.escalation.id,
    bundle: c.tickets.length > 1,
    title: titleOf(c, deps),
    mark: markOf(c.group),
  };
}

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
      el('span', { class: 'row-stage' }, stageNow(t, currentKinds())),
    ),
  );
}

/** 答えている最中の表示。1 件ずつ送り、実行が終わるのを待つので、時間がかかることを言う */
export function applyingView(): HTMLElement | null {
  if (!applying) return null;
  return el(
    'section',
    { class: 'cv', 'aria-live': 'polite' },
    el('h3', { class: 'cv-title' }, '答えています'),
    el(
      'p',
      { class: 'cv-text' },
      '1 件ずつ答えて、分身の続きの作業が終わるのを待ってから、次に進みます。',
    ),
    el(
      'ul',
      { class: 'consult-tickets' },
      ...applying.map((p) =>
        ticketLine(p.ticket, null, [ITEM_STATE_TEXT[p.state]]),
      ),
    ),
  );
}

/** そのチケットは、いま答えている最中のものか（ほかのチケットの面には、進み具合を出さない） */
export const isApplyingTicket = (id: string): boolean =>
  applying?.some((p) => p.ticket.id === id) ?? false;

/** さっきの答えの結果。失敗したものは相談に残っている。ticketId があれば、そのチケットの答えだったときだけ出す */
export function reportNotice(
  redraw: () => void,
  ticketId?: string,
): HTMLElement | null {
  if (!report || (ticketId !== undefined && !report.ticketIds.has(ticketId)))
    return null;
  return el(
    'div',
    { class: 'consult-report', role: 'status' },
    ...report.lines.map((line) => el('p', {}, line)),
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

/** 印、種類を言葉で、チケット（押すとダイヤでそのチケットを開く）、チケットの種類と駅 */
function headLine(c: Consultation, deps: ConsultDeps): HTMLElement {
  const first = c.tickets[0]!;
  const sameStation = c.tickets.every((t) => t.stage === first.stage);
  const refs = c.tickets.flatMap((t, i) => [
    i ? ' ＋ ' : '',
    el(
      'button',
      {
        type: 'button',
        class: 'link cv-ref',
        onclick: () => deps.open(t.id),
      },
      `${repoName(t.repo)}#${t.number}`,
    ),
  ]);
  const mark = markOf(c.group);
  return el(
    'div',
    { class: 'cv-head' },
    el('i', {
      class: `mk ${mark}`,
      role: 'img',
      'aria-label': mark === 'gate' ? '関所' : '分身の判断',
    }),
    el('span', { class: 'cv-kind' }, KIND_WORDS[c.group]),
    el(
      'span',
      { class: 'cv-tag' },
      ...refs,
      first.kind ? ' ・ ' : '',
      first.kind ? kindMark(first.kind) : null,
      first.kind ? kindName(currentKinds(), first.kind) : '',
      sameStation ? ` ・ ${stageNow(first, currentKinds())}` : '',
    ),
  );
}

/** 選択肢を、そのまま言える形で: 「1 文」と、選ぶとどうなるか。おすすめは言葉で添える */
function optionLine(o: Escalation['options'][number]): HTMLElement {
  return el(
    'li',
    { class: 'cv-option' },
    el(
      'span',
      { class: 'cv-option-head' },
      el('span', { class: 'cv-option-no' }, String(o.number)),
      el('span', { class: 'cv-option-text' }, o.text),
      o.recommended
        ? el(
            'span',
            { class: 'cv-option-tag' },
            `（${recommendWords(o.recommendedBy).tag}）`,
          )
        : null,
    ),
    o.consequence
      ? el('span', { class: 'cv-option-effect' }, `選ぶと: ${o.consequence}`)
      : null,
    o.needsInput
      ? el('span', { class: 'cv-option-effect' }, `入力が必要: ${o.inputHint}`)
      : null,
  );
}

const section = (label: string, ...children: (Node | null)[]) =>
  el(
    'section',
    { class: 'cv-section' },
    el('h4', { class: 'cv-label' }, label),
    ...children,
  );

/** まとめた相談では、全部のチケットで同じ文のものだけ、共通の説明として出す */
const common = (
  details: (ConsultDetail | undefined)[],
  pick: (e: Escalation) => string,
): string => {
  const texts = details.map((d) => (d ? pick(d.parsed).trim() : ''));
  return texts[0] && texts.every((x) => x === texts[0]) ? texts[0] : '';
};

/** 1 件を読み直して送る。送る直前に、本人が読んだ確認と選択肢のままかを確かめる（planSend） */
function sendOne(
  t: Ticket,
  pick: Escalation['options'][number],
  seen: string | undefined,
  deps: ConsultDeps,
): () => Promise<RunState> {
  return async () => {
    const read = deps.detailOf(t);
    if (!read)
      throw new SkipSend('相談の中身を読めていないので、答えませんでした');
    const plan = planSend(pick, seen, read, await deps.reread(t));
    if (!plan.ok) throw new SkipSend(plan.reason);
    return window.twin.answerTicket(
      t.id,
      plan.text,
      plan.escalationId,
      plan.permitOption,
    );
  };
}

/** ボタンで答える。チェックを外したチケットは単独の相談にして、残りに 1 件ずつ答える */
function answerWith(
  c: Consultation,
  deps: ConsultDeps,
  pick: Escalation['options'][number],
  view: ConsultState,
): void {
  // 答えている最中に、もう一度押されても、2 回目は送らない
  if (applying) return;
  const first = deps.detailOf(c.tickets[0]!);
  const seen = first?.permit ? permitSignature(first.permit) : undefined;
  const left = c.tickets.filter((t) => view.unchecked.has(t.id));
  if (left.length) deps.leaveOut(left);
  report = undefined;
  const items = c.tickets
    .filter((t) => !view.unchecked.has(t.id))
    .map((t) => ({ ticket: t, send: sendOne(t, pick, seen, deps) }));
  const ticketIds = new Set(items.map((i) => i.ticket.id));
  applying = items.map((i) => ({ ticket: i.ticket, state: 'waiting' }));
  state = { key: '', unchecked: new Set() };
  deps.redraw();
  void applyInOrder(items, deps.apply, (p) => {
    applying = p;
    deps.redraw();
  })
    .then((p) => {
      report = p.every((i) => i.state === 'done')
        ? undefined
        : { lines: summarizeApply(p), ticketIds };
      applying = undefined;
      deps.redraw();
      deps.refresh();
    })
    .catch((e: unknown) => {
      report = {
        lines: [`答えている途中で止まりました: ${errorText(e)}`],
        ticketIds,
      };
      applying = undefined;
      deps.redraw();
    });
}

/** ボタンで確定する選択肢ごとの確定のボタン 1 つ。名前は選択肢の文（許可は「許可して続ける」）。打った文の返答が動いているあいだは押せない */
function confirmButtons(
  c: Consultation,
  deps: ConsultDeps,
  buttons: Escalation['options'],
  view: ConsultState,
): HTMLElement[] {
  const n = c.tickets.filter((t) => !view.unchecked.has(t.id)).length;
  const count = c.tickets.length > 1 ? `（${n} 件）` : '';
  // 前の答えを分身が進めているあいだは、押しても送らない（answerWith）。押せる見た目のまま黙って何もしない、にしない
  const busy = deps.flow.state().phase.kind !== 'idle' || isApplying();
  return buttons.map((o) =>
    el(
      'button',
      {
        type: 'button',
        class: 'cv-confirm',
        disabled: busy || n === 0,
        onclick: () => answerWith(c, deps, o, view),
      },
      `${isPermitOption(o) ? PERMIT_SUBMIT_LABEL : o.text}${count}`,
    ),
  );
}

/** 見てほしい PR（確認が指すもの）を先頭に、そのチケットの PR をすべて。「PR を見る」は、本人がこれから決めるときに開く入口 */
function prFacts(
  d: ConsultDetail | undefined,
  t: Ticket,
  deps: ConsultDeps,
): HTMLElement | null {
  if (!d) return null;
  const linked = pullRequestOf(d);
  const prs: PullRequest[] = linked
    ? [linked, ...d.pullRequests.filter((p) => p !== linked)]
    : d.pullRequests;
  if (!prs.length) return null;
  const review = reviewEntryLabel(t, prs, currentKinds());
  return el(
    'div',
    { class: 'cv-prs' },
    el('ul', { class: 'pr-list' }, ...prs.map((p) => pullRequestCard(p))),
    review
      ? el(
          'button',
          {
            type: 'button',
            class: 'secondary small',
            onclick: () => deps.openReview(t.id),
          },
          review,
        )
      : null,
  );
}

/**
 * 決める材料。マージは PR、止めた操作と許可の確認は操作の全文。
 * 操作の記録があるなら、相談の種類によらず出す（許可を求めなかった依頼も、本人が見て決める）。まとめた相談は、チケットの行が材料
 */
function gateBody(
  c: Consultation,
  d: ConsultDetail | undefined,
  permitShown: boolean,
  deps: ConsultDeps,
): (HTMLElement | null)[] {
  if (c.tickets.length > 1 || !d) return [];
  return [
    c.group === 'merge' ? prFacts(d, c.tickets[0]!, deps) : null,
    operationBlock({
      ...(d.permit && permitShown ? { permit: d.permit } : {}),
      operations: d.operations,
      blocked: d.parsed.blocked,
      kind: d.escalation.marker?.attrs.reason,
      mode: operationMode(d.escalation.marker?.attrs),
    }),
  ];
}

function bundleList(
  c: Consultation,
  deps: ConsultDeps,
  view: ConsultState,
  details: (ConsultDetail | undefined)[],
): HTMLElement {
  const facts = lineFacts(c.group, details);
  return el(
    'ul',
    { class: 'consult-tickets' },
    ...c.tickets.map((t, i) => {
      const box = el('input', {
        type: 'checkbox',
        'aria-label': `#${t.number} にも答える`,
        checked: !view.unchecked.has(t.id),
        onchange: (e: Event) => {
          if ((e.target as HTMLInputElement).checked)
            view.unchecked.delete(t.id);
          else view.unchecked.add(t.id);
          deps.redraw();
        },
      });
      return ticketLine(
        t,
        el('label', { class: 'consult-check' }, box),
        lineNotes(facts[i], {
          bundle: true,
          group: c.group,
          headline: details[i]?.parsed.headline ?? deps.headlineOf(t),
          failure: details[i] ? undefined : deps.errorOf(t),
        }),
      );
    }),
  );
}

/** まとめた相談を 1 件ずつに分ける。文で選べる選択肢は、1 件ずつの相談でだけ選べる */
function splitButton(c: Consultation, deps: ConsultDeps): HTMLElement {
  return el(
    'p',
    { class: 'cv-split' },
    el(
      'button',
      {
        type: 'button',
        class: 'link',
        onclick: () => {
          deps.leaveOut(c.tickets);
          deps.redraw();
        },
      },
      '1 件ずつ答える',
    ),
  );
}

/** 分身の説明（したかったこと、操作なしで進めると）。選択肢の一部に見えないよう、背景に置く */
function explanationRows(
  d: ConsultDetail,
  bundle: boolean,
): HTMLElement | null {
  const items = d.parsed.explanations;
  if (bundle || !items?.length) return null;
  const requested = d.escalation.marker?.attrs.requested === '1';
  return explanationBlock(
    requested ? items.filter((x) => !x.note) : items,
    !requested,
  );
}

/** 背景: 分身の説明、背景の文、おすすめの理由、見てほしいもの。無ければ出さない */
function backgroundSection(
  c: Consultation,
  details: (ConsultDetail | undefined)[],
  options: Escalation['options'],
): HTMLElement | null {
  const d = details[0];
  const requested = d?.escalation.marker?.attrs.requested === '1';
  const background = common(details, (e) => e.background);
  const reason = common(details, (e) => e.recommendedReason);
  const rec = options.find((o) => o.recommended);
  const lookAt =
    c.tickets.length === 1 && d
      ? requested
        ? d.parsed.lookAt
        : withoutRestated(d.parsed.lookAt, background)
      : [];
  const rows = [
    d ? explanationRows(d, c.tickets.length > 1) : null,
    background && !requested ? el('p', { class: 'cv-text' }, background) : null,
    // 勧める案が無いときの「勧めない理由」は、決める助けにならないので出さない
    reason && rec
      ? el(
          'p',
          { class: 'cv-text' },
          el(
            'span',
            { class: 'cv-label' },
            recommendWords(rec.recommendedBy).reason,
          ),
          ` ${reason}`,
        )
      : null,
    lookAt.length ? lookAtList(lookAt, d?.pullRequests ?? []) : null,
  ].filter((n): n is HTMLElement => n !== null);
  return rows.length ? section('背景', ...rows) : null;
}

/** 読み込み中、または読めなかったときの 1 行 */
const unreadNote = (c: Consultation, deps: ConsultDeps): HTMLElement =>
  el(
    'p',
    { class: 'muted' },
    c.tickets.some((t) => deps.errorOf(t))
      ? '相談の中身を読めませんでした。チケットを開いて確かめてください'
      : '相談の中身を読み込んでいます…',
  );

/** 確定のボタン（と PR を作って続けるボタン）。ボタンで答える選択肢が無ければ空 */
function footButtons(
  c: Consultation,
  deps: ConsultDeps,
  view: ConsultState,
  first: ConsultDetail,
  options: Escalation['options'],
): HTMLElement[] {
  const reason = deps.reasonOf(c.tickets[0]!);
  const forced = deps.flow.forced(replyTarget(c, deps)?.key ?? '');
  const confirm = confirmButtons(
    c,
    deps,
    options.filter((o) => needsButton(o, reason, forced)),
    view,
  );
  const openPr =
    c.tickets.length === 1 && first.canOpenPullRequest
      ? openPrButton(
          c.tickets[0]!.id,
          deps.refresh,
          first.canOpenPullRequest,
          deps.flow.state().phase.kind !== 'idle' || isApplying(),
        )
      : null;
  const waiting =
    applying && confirm.length
      ? el(
          'span',
          { class: 'cv-wait muted' },
          `分身が ${applying
            .filter((p) => p.state === 'running' || p.state === 'waiting')
            .map((p) => `${repoName(p.ticket.repo)}#${p.ticket.number}`)
            .join('、')} を進めています。終わると押せます`,
        )
      : null;
  return [waiting, openPr, ...confirm].filter(
    (n): n is HTMLElement => n !== null,
  );
}

/** 決めるのに要ること: 選択肢。関所でなければ、決める材料と確定のボタンもここ（関所は、背景のあとの枠に置く） */
function needSection(
  c: Consultation,
  first: ConsultDetail,
  options: Escalation['options'],
  permitHidden: boolean,
  gate: { body: HTMLElement[]; foot: HTMLElement[] },
): HTMLElement {
  const { parsed } = first;
  const bundle = c.tickets.length > 1;
  const framed = markOf(c.group) === 'gate';
  return section(
    '決めるのに要ること',
    options.length
      ? el('ol', { class: 'cv-options' }, ...options.map(optionLine))
      : null,
    // 構造の無い確認（古い形式や手書き）は、本文をそのまま見せる。選ぶ番号は無いので、打った文は方針として渡る
    !parsed.structured && !parsed.question && !bundle
      ? el(
          'div',
          { class: 'answer-raw' },
          commentBody(stripMarkers(first.escalation.body)),
        )
      : null,
    permitHidden ? el('p', { class: 'muted' }, PERMIT_UNAVAILABLE) : null,
    framed
      ? null
      : gate.body.length
        ? el('div', { class: 'cv-operation' }, ...gate.body)
        : null,
    framed || !gate.foot.length
      ? null
      : el('div', { class: 'cv-confirm-row' }, ...gate.foot),
  );
}

/** 関所の枠: 決める材料（PR、操作の全文）と、確定のボタン。いちばん最後に置く */
function gateFrame(gate: {
  body: HTMLElement[];
  foot: HTMLElement[];
}): HTMLElement | null {
  return gate.body.length || gate.foot.length
    ? el(
        'div',
        { class: 'cv-gate' },
        ...gate.body,
        gate.foot.length
          ? el('div', { class: 'cv-gate-foot' }, ...gate.foot)
          : null,
      )
    : null;
}

export function consultationView(
  c: Consultation | undefined,
  deps: ConsultDeps,
): HTMLElement | null {
  if (!c) return null;
  const details = c.tickets.map((t) => deps.detailOf(t));
  const first = details[0];
  const view = stateOf(replyTarget(c, deps)?.key ?? c.id);
  const { options, hidden } = offeredOptions(
    first?.parsed.options ?? [],
    first?.permit,
    first?.escalation.id,
  );
  const title = titleOf(c, deps);
  const gate = first
    ? {
        body: gateBody(c, first, options.some(isPermitOption), deps).filter(
          (n): n is HTMLElement => n !== null,
        ),
        foot: footButtons(c, deps, view, first, options),
      }
    : { body: [], foot: [] };
  const framed = markOf(c.group) === 'gate';
  return el(
    'section',
    { class: `cv ${markOf(c.group)}` },
    headLine(c, deps),
    el('h3', { class: 'cv-title', title }, title),
    c.why ? el('p', { class: 'cv-why' }, c.why) : null,
    c.tickets.length > 1 ? bundleList(c, deps, view, details) : null,
    first ? needSection(c, first, options, hidden, gate) : unreadNote(c, deps),
    backgroundSection(c, details, options),
    framed ? gateFrame(gate) : null,
    c.tickets.length > 1 ? splitButton(c, deps) : null,
  );
}
