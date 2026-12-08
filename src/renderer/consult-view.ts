import type { AskGroup } from '../shared/ask-group';
import { recommendWords } from '../shared/escalation';
import {
  PERMIT_SUBMIT_LABEL,
  isPermitOption,
  permitKey,
  permitSignature,
} from '../shared/permit';
import { textChoosable } from '../shared/reply-policy';
import {
  KIND_NAME,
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
import { PR_EXCERPT_LINES, commentBody, pullRequestCard } from './body-view';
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
  checkSend,
  lineFacts,
  lineNotes,
  pullRequestOf,
  type ConsultDetail,
} from './consultation-send';
import { el, errorText } from './dom';
import {
  answerText,
  needsTicketScreen,
  type Escalation,
} from './escalation-view';
import { repoName, stageNow } from './home';
import { openPrButton } from './open-pr-button';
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
let report: string[] | undefined;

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
  return (
    parsed?.question.trim() || parsed?.headline || deps.headlineOf(t) || t.title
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

/** 選択肢が、ボタンで確定する側か。言葉で選べるものには、ボタンを付けない */
function needsButton(
  o: Escalation['options'][number],
  reason: string | undefined,
  forced: ReturnType<ReplyFlow['forced']>,
): boolean {
  if (needsTicketScreen(o)) return false;
  return (
    isPermitOption(o) ||
    !textChoosable(reason, o.text) ||
    forced.all ||
    forced.options.has(o.number)
  );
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
      el('span', { class: 'row-stage' }, stageNow(t)),
    ),
  );
}

/** 答えている最中の表示。1 件ずつ送り、実行が終わるのを待つので、時間がかかることを言う */
function progressView(progress: ApplyProgress[]): HTMLElement {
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
      first.kind ? ` ・ ${KIND_NAME[first.kind]}` : '',
      sameStation ? ` ・ ${stageNow(first)}` : '',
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

/** 1 件を読み直して送る。送る直前に、本人が読んだ確認と選択肢のままかを確かめる（checkSend、許可の印の照合） */
function sendOne(
  t: Ticket,
  pick: Escalation['options'][number],
  seen: string | undefined,
  deps: ConsultDeps,
): () => Promise<RunState> {
  const shown = {
    number: pick.number,
    text: pick.text,
    consequence: pick.consequence,
    needsInput: pick.needsInput,
  };
  return async () => {
    const read = deps.detailOf(t);
    if (!read)
      throw new SkipSend('相談の中身を読めていないので、答えませんでした');
    // 許可は、最初に見せた操作と同じものを持つチケットにだけ（1 回の操作で、違う操作を許可しない）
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
    // 許可の中身は、コアが止めたときに残した記録から作る。送るのは選択肢の行だけ（補足を付けない）
    const permitOption =
      isPermit && check.permit?.option === check.option.number
        ? check.option.number
        : undefined;
    return window.twin.answerTicket(
      t.id,
      answerText(check.option, ''),
      check.escalation.id,
      permitOption,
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
  const busy = deps.flow.state().phase.kind !== 'idle';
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

function prFacts(d: ConsultDetail | undefined): HTMLElement | null {
  const linked = d && pullRequestOf(d);
  const prs: PullRequest[] = linked ? [linked] : (d?.pullRequests ?? []);
  return prs.length
    ? el(
        'ul',
        { class: 'pr-list' },
        ...prs.map((p) => pullRequestCard(p, PR_EXCERPT_LINES)),
      )
    : null;
}

/** 関所の枠に入れる、決める材料。マージは PR、許可は操作の全文（まとめた相談は、チケットの行が材料） */
function gateBody(
  c: Consultation,
  d: ConsultDetail | undefined,
  permitShown: boolean,
): (HTMLElement | null)[] {
  if (c.tickets.length > 1 || !d) return [];
  if (c.group === 'merge') return [prFacts(d)];
  if (c.group !== 'permission') return [];
  return [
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
  const lookAt = c.tickets.length === 1 && d ? d.parsed.lookAt : [];
  const rows = [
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

/** 決めるのに要ること: 選択肢、分身の説明、確定の材料と、確定のボタン */
function needSection(
  c: Consultation,
  deps: ConsultDeps,
  view: ConsultState,
  first: ConsultDetail,
  options: Escalation['options'],
  permitHidden: boolean,
): HTMLElement {
  const { parsed } = first;
  const bundle = c.tickets.length > 1;
  const requested = first.escalation.marker?.attrs.requested === '1';
  const reason = deps.reasonOf(c.tickets[0]!);
  const forced = deps.flow.forced(replyTarget(c, deps)?.key ?? '');
  const confirm = confirmButtons(
    c,
    deps,
    options.filter((o) => needsButton(o, reason, forced)),
    view,
  );
  const openPr =
    !bundle && first.canOpenPullRequest
      ? openPrButton(c.tickets[0]!.id, deps.refresh, first.canOpenPullRequest)
      : null;
  const foot = [openPr, ...confirm].filter((n): n is HTMLElement => n !== null);
  const body = gateBody(c, first, options.some(isPermitOption)).filter(
    (n): n is HTMLElement => n !== null,
  );
  const gate = markOf(c.group) === 'gate';
  return section(
    '決めるのに要ること',
    options.length
      ? el('ol', { class: 'cv-options' }, ...options.map(optionLine))
      : null,
    !bundle && parsed.explanations?.length
      ? explanationBlock(
          requested
            ? parsed.explanations.filter((x) => !x.note)
            : parsed.explanations,
          !requested,
        )
      : null,
    // 構造の無い確認（古い形式や手書き）は、本文をそのまま見せる
    !parsed.structured && !parsed.question && !bundle
      ? el(
          'div',
          { class: 'answer-raw' },
          commentBody(stripMarkers(first.escalation.body)),
        )
      : null,
    permitHidden ? el('p', { class: 'muted' }, PERMIT_UNAVAILABLE) : null,
    gate && (body.length || foot.length)
      ? el(
          'div',
          { class: 'cv-gate' },
          ...body,
          foot.length ? el('div', { class: 'cv-gate-foot' }, ...foot) : null,
        )
      : foot.length
        ? el('div', { class: 'cv-confirm-row' }, ...foot)
        : null,
  );
}

export function consultationView(
  c: Consultation | undefined,
  deps: ConsultDeps,
): HTMLElement | null {
  if (applying) return progressView(applying);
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
  return el(
    'section',
    { class: `cv ${markOf(c.group)}` },
    headLine(c, deps),
    el('h3', { class: 'cv-title', title }, title),
    c.why ? el('p', { class: 'cv-why' }, c.why) : null,
    c.tickets.length > 1 ? bundleList(c, deps, view, details) : null,
    first
      ? needSection(c, deps, view, first, options, hidden)
      : unreadNote(c, deps),
    backgroundSection(c, details, options),
    c.tickets.length > 1 ? splitButton(c, deps) : null,
  );
}
