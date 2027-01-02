import { askGroupOf, type AskGroup } from '../shared/ask-group';
import { recommendWords } from '../shared/escalation';
import {
  PERMIT_SUBMIT_LABEL,
  isPermitOption,
  permitSignature,
} from '../shared/permit';
import { numberOnly } from '../shared/reply';
import {
  needsButton,
  isWriteOption,
  textChoosable,
} from '../shared/reply-policy';
import {
  type PullRequest,
  type Ticket,
  type TicketComment,
  type TicketDetail,
} from '../shared/types';
import {
  SkipSend,
  applyInOrder,
  summarizeApply,
  type ApplyItem,
  type ApplyVerb,
  type ApplyProgress,
  type ItemState,
} from './bundle-apply';
import { commentBody, pullRequestCard } from './body-view';
import {
  closedPrHeadline,
  closedPrOf,
  closedPrTitle,
  tidyCheck,
} from './closed-pr';
import {
  PERMIT_UNAVAILABLE,
  explanationBlock,
  lookAtList,
  offeredOptions,
  operationBlock,
  operationMode,
  perspectivesBlock,
} from './consult-parts';
import type { Consultation } from './consultation-queue';
import {
  lineFacts,
  lineNotes,
  planSend,
  pullRequestOf,
  type ConsultDetail,
} from './consultation-send';
import {
  el,
  errorText,
  preventEnterRepeat,
  rememberedDetails,
  type OpenState,
} from './dom';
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
import { reviewEntryLabel, type ReviewPreview } from './review-entry';
import { SEND_WAIT_NOTE } from './dictation';
import type { ReplyBox } from './reply-box';
import type { Mark, ReplyFlow, ReplyTarget } from './reply-flow';
import { stripMarkers } from './run-view';
import {
  TIDY_ACTIONS,
  canTidy,
  type TicketActions,
  type TidyAction,
} from './ticket-tidy';
import { tidyButton } from './tidy-button';
import { track } from './track-view';

/**
 * 相談 1 つの表示。ホームの会話とチケットの右の面で同じものを使う。
 * 上から: 印と種類とチケット、題、決めるのに要ること（選択肢を言える形で。マージと許可は操作の全文か PR と、確定のボタン）、背景。
 * 単独の相談は行を押しても文で答えられる。マージや許可などは別のボタンで確定する。
 * まとめた相談の答えは、チケットごとに、そのチケット自身の確認へ 1 件ずつ送る。値は必ず textContent で入れる
 */

export type { ConsultDetail };

export interface ConsultDeps {
  /** 外したチケットの ID と、外した時点の確認コメント ID。確認が変われば効かないので、古い印は消さなくてよい */
  unchecked: Map<string, number>;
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
  /** 答えを送ったので、その相談を（一覧を読み直すまで）また出さない */
  answered: (key: string) => void;
  /** 送信を見送った場合も、直前に読んだ PR の状態を画面に反映する */
  accept: (detail: TicketDetail) => void;
  /** 送る直前に、そのチケットを読み直す */
  reread: (t: Ticket) => Promise<TicketDetail>;
  /** 相談の中身を読めなかった理由（読めていれば undefined） */
  errorOf: (t: Ticket) => string | undefined;
  /** 一覧と、片付けたチケットを開いていればその面を読み直す */
  refresh: (tidied?: ReadonlySet<string>) => Promise<void>;
  actions: TicketActions;
  flow: ReplyFlow;
  /** 「PR を見る」画面を開く（マージの確認の PR の隣） */
  openReview: (visible: ReviewPreview) => void;
}

// 描き直しで消さないよう、画面を開いているあいだだけ、ここに持つ。
interface ConsultState {
  selected: Ticket[];
  left: Ticket[];
}
let applying: ApplyProgress[] | undefined;
let applyingVerb: ApplyVerb = 'answer';
/** さっきの答えの結果の文と、その答えに含まれていたチケット */
let report: { lines: string[]; ticketIds: Set<string> } | undefined;
/** 答え以外の操作の失敗。続けて起きても前のものが消えないよう、チケットごとに最後の 1 つを持つ */
const failures = new Map<string, string>();

export const isApplying = (): boolean => applying !== undefined;

/** 枠の印はマージと許可。分身の判断は、それ以外 */
export const markOf = (group: AskGroup): Mark =>
  group === 'stuck' ? 'judgement' : 'gate';

/** 閉じた PR の確認は、ゲートではなく分身の判断と同じ印（マージの枠は出さない） */
const markOfConsult = (c: Pick<Consultation, 'group' | 'closed'>): Mark =>
  c.closed ? 'judgement' : markOf(c.group);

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

const ITEM_STATE_TEXT: Record<ApplyVerb, Record<ItemState, string>> = {
  answer: {
    waiting: 'これから送ります',
    running: '送っています',
    done: '答えました',
    failed: '答えられませんでした',
    skipped: '答えませんでした（相談に残ります）',
    untried: 'まだ答えていません',
  },
  tidy: {
    waiting: 'これから片付けます',
    running: '片付けています',
    done: '片付けました',
    failed: '片付けられませんでした',
    skipped: '片付けませんでした（相談に残ります）',
    untried: 'まだ片付けていません',
  },
};

const APPLYING_TITLE: Record<ApplyVerb, string> = {
  answer: '答えを送っています',
  tidy: '片付けています',
};

/** 相談の鍵。チケットの id と、そのチケットの確認のコメントの id。確認が新しくなれば別の相談 */
export const ticketKey = (t: Ticket, escalation: TicketComment): string =>
  `${t.id}@${escalation.id}`;

/** 相談の題は、聞かれていることの全文（見出しは 30 文字で切れていて、何を聞かれているかが分からないことがある） */
function titleOf(c: Consultation, deps: ConsultDeps): string {
  if (c.closed && c.tickets.length > 1)
    return `${c.tickets.length} 件の PR が閉じられています。それぞれのチケットをどうしますか？`;
  if (c.tickets.length > 1) return GROUP_TITLE[c.group](c.tickets.length);
  const t = c.tickets[0]!;
  const closed = closedPrOf(deps.reasonOf(t), deps.detailOf(t));
  if (c.closed && closed) return closedPrTitle(closed);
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
    ...(c.closed
      ? {
          closedPr: {
            optionTexts: details[0]?.parsed.options.map((o) => o.text) ?? [],
          },
        }
      : {}),
    title: titleOf(c, deps),
    mark: markOfConsult(c),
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

/** 答えを送っている最中の表示（数秒）。実行が終わるのは待たない */
export function applyingView(): HTMLElement | null {
  if (!applying) return null;
  return el(
    'section',
    { class: 'cv', 'aria-live': 'polite' },
    el('h3', { class: 'cv-title' }, APPLYING_TITLE[applyingVerb]),
    el(
      'ul',
      { class: 'consult-tickets' },
      ...applying.map((p) =>
        ticketLine(p.ticket, null, [ITEM_STATE_TEXT[applyingVerb][p.state]]),
      ),
    ),
  );
}

/** そのチケットは、いま答えを送っている最中のものか（ほかのチケットの面には、進み具合を出さない） */
export const isApplyingTicket = (id: string): boolean =>
  applying?.some((p) => p.ticket.id === id) ?? false;

/** さっきの答えの結果と、操作の失敗。答えに失敗したものは相談に残っている。ticketId があれば、そのチケットの分だけ出す */
export function reportNotice(
  redraw: () => void,
  ticketId?: string,
): HTMLElement | null {
  const answer =
    ticketId === undefined || report?.ticketIds.has(ticketId)
      ? report
      : undefined;
  const failed = [...failures].filter(
    ([id]) => ticketId === undefined || id === ticketId,
  );
  const lines = [...(answer?.lines ?? []), ...failed.map(([, text]) => text)];
  if (!lines.length) return null;
  return el(
    'div',
    { class: 'consult-report', role: 'status' },
    ...lines.map((line) => el('p', {}, line)),
    el(
      'button',
      {
        type: 'button',
        class: 'link',
        onclick: () => {
          if (answer) report = undefined;
          for (const [id] of failed) failures.delete(id);
          redraw();
        },
      },
      '閉じる',
    ),
  );
}

/** 答え以外の操作（続きを進める・止める・順番から外す・片付ける）の失敗を、答えの結果と同じ欄に出す。ホームには、そのチケットの実行の記録が見えないため */
export function reportFailure(
  ticketId: string,
  text: string,
  redraw: () => void,
): void {
  failures.set(ticketId, text);
  redraw();
}

/** そのチケットが動き始めた、または片付いたので、前の失敗を消す（描き直しは呼ぶ側） */
export const clearFailure = (ticketId: string): void =>
  void failures.delete(ticketId);

export function updateFailure(
  ticketId: string,
  previous: string,
  text: string,
  redraw: () => void,
): void {
  if (failures.get(ticketId) === `${ticketId}: ${previous}`)
    reportFailure(ticketId, `${ticketId}: ${text}`, redraw);
}

/** 印、種類を言葉で、チケット（押すとそのチケットを開く）、チケットの種類と段階 */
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
        'data-focus': `ticket:${t.id}`,
        onclick: () => deps.open(t.id),
      },
      `${repoName(t.repo)}#${t.number}`,
    ),
  ]);
  const mark = markOfConsult(c);
  return el(
    'div',
    { class: 'cv-head' },
    el('i', {
      class: `mk ${mark}`,
      role: 'img',
      'aria-label': mark === 'gate' ? 'マージ・許可の確認' : '分身の判断',
    }),
    el(
      'span',
      { class: 'cv-kind' },
      c.closed ? '閉じた PR' : KIND_WORDS[c.group],
    ),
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

interface OptionInput {
  place: 'home' | 'pane';
  box: Pick<ReplyBox, 'focus' | 'prefill'>;
}

/** 選択肢を、そのまま言える形で: 「1 文」と、選ぶとどうなるか。おすすめは言葉で添える */
function optionLine(
  o: Escalation['options'][number],
  deps: ConsultDeps,
  input: OptionInput,
  target: ReplyTarget | undefined,
  reason: string | undefined,
): HTMLElement {
  const parts = [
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
  ];
  const { flow } = deps;
  const forced = flow.forced(target?.key ?? '');
  const number = String(o.number);
  if (
    !target ||
    target.bundle ||
    target.closedPr ||
    forced.all ||
    forced.options.has(o.number) ||
    needsButton(o, reason, forced) ||
    numberOnly(number) !== o.number
  )
    return el('li', { class: 'cv-option' }, ...parts);
  const write = isWriteOption(o);
  const focusKey = JSON.stringify([
    'option',
    target.key,
    number,
    o.text,
    o.consequence,
  ]);
  const busy = () => flow.state().phase.kind !== 'idle' || isApplying();
  return el(
    'li',
    { class: 'cv-option' },
    el(
      'button',
      {
        type: 'button',
        class: 'cv-pick',
        'data-focus': focusKey,
        'data-key': input.place === 'pane' ? focusKey : undefined,
        'aria-disabled': busy() ? 'true' : undefined,
        onkeydown: preventEnterRepeat,
        onclick: (e) => {
          if (busy() || !flow.shown(target.key, input.place)) return;
          const selection = window.getSelection?.();
          if (
            selection &&
            (e as MouseEvent).detail &&
            !selection.isCollapsed &&
            selection.containsNode(e.currentTarget as Node, true)
          )
            return;
          if (!flow.canRefreshPane()) {
            flow.say(SEND_WAIT_NOTE);
            return;
          }
          if (write && o.needsInput && textChoosable(reason, o.text)) {
            input.box.prefill(number + '. ');
            return;
          }
          if (write) input.box.focus();
          else
            void flow.submit(number, target, { place: input.place, option: o });
        },
      },
      ...parts,
    ),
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

async function rereadForSend(
  t: Ticket,
  read: ConsultDetail,
  deps: ConsultDeps,
) {
  const fresh = await deps.reread(t);
  const shown = pullRequestOf(read);
  // 関係のないリポジトリが読めないだけなら止めない。見せた PR が読めていれば、状態を確かめられる
  if (
    askGroupOf(deps.reasonOf(t)) === 'merge' &&
    fresh.pullRequestErrors.length &&
    shown &&
    !fresh.pullRequests.some(
      (p) => p.repo === shown.repo && p.number === shown.number,
    )
  )
    throw new SkipSend(
      'PR を読めなかったので送りませんでした。もう一度お試しください。',
    );
  return fresh;
}

/** 1 件を読み直して送る。送る直前に、本人が読んだ確認と選択肢のままかを確かめる（planSend） */
function sendOne(
  t: Ticket,
  pick: Escalation['options'][number],
  seen: string | undefined,
  deps: ConsultDeps,
): () => Promise<void> {
  return async () => {
    const read = deps.detailOf(t);
    if (!read)
      throw new SkipSend('相談の中身を読めていないので、答えませんでした');
    const fresh = await rereadForSend(t, read, deps);
    const plan = planSend(pick, seen, read, fresh);
    if (!plan.ok) {
      // PR だけが閉じたときは Issue の更新日時が変わらない。
      deps.accept(fresh);
      throw new SkipSend(plan.reason);
    }
    await window.twin.answerTicket(
      t.id,
      plan.text,
      plan.escalationId,
      plan.permitOption,
    );
    // 一覧を読み直すまでの間、答えたばかりの相談を、また出さない
    deps.answered(ticketKey(t, read.escalation));
  };
}

/** チェックを外したチケットは単独の相談にして、残りに 1 件ずつ行う（送る直前の確かめは、1 件ごとの send の中） */
function applyAll(
  c: Consultation,
  deps: ConsultDeps,
  view: ConsultState,
  verb: ApplyVerb,
  send: (t: Ticket) => ApplyItem['send'],
): void {
  // 送っている最中（数秒）に、もう一度押されても、2 回目は送らない
  if (applying) return;
  const { selected, left } = view;
  if (!selected.length) return;
  if (left.length) deps.leaveOut(left);
  report = undefined;
  for (const t of selected) failures.delete(t.id);
  const items = selected.map((t) => ({ ticket: t, send: send(t) }));
  const ticketIds = new Set(items.map((i) => i.ticket.id));
  applyingVerb = verb;
  applying = items.map((i) => ({ ticket: i.ticket, state: 'waiting' }));
  deps.redraw();
  void applyInOrder(items, (p) => {
    applying = p;
    deps.redraw();
  })
    .then((p) => {
      report = p.every((i) => i.state === 'done' && !i.note)
        ? undefined
        : { lines: summarizeApply(p, verb), ticketIds };
      applying = undefined;
      deps.redraw();
      // 返答を投稿すると 1 件ごとに onRunState が一覧を読む。見送りや失敗では通知がないことがある。
      if (verb === 'tidy') deps.refresh(ticketIds);
      else if (p.some((item) => item.state !== 'done')) deps.refresh();
    })
    .catch((e: unknown) => {
      report = {
        lines: [
          `${verb === 'tidy' ? '片付けている' : '答えている'}途中で止まりました: ${errorText(e)}`,
        ],
        ticketIds,
      };
      applying = undefined;
      deps.redraw();
    });
}

/** ボタンで答える */
function answerWith(
  c: Consultation,
  deps: ConsultDeps,
  pick: Escalation['options'][number],
  view: ConsultState,
): void {
  const first = deps.detailOf(c.tickets[0]!);
  const seen = first?.permit ? permitSignature(first.permit) : undefined;
  applyAll(c, deps, view, 'answer', (t) => sendOne(t, pick, seen, deps));
}

/**
 * 閉じた PR の相談の答え（片付け）。確かめてから、1 件ずつ、読み直して行う。
 * 確認を出してから押すまでに PR が再オープンされていることがあるので、読み直した結果が閉じた PR のままでなければ、
 * そのチケットは片付けず理由を出す（相談に残る）。片付けは closeTicket / releaseTicket だけで、マージの相談への答えとしては記録しない
 */
function tidyWith(
  c: Consultation,
  deps: ConsultDeps,
  action: TidyAction,
  view: ConsultState,
): void {
  const n = view.selected.length;
  if (!n || applying) return;
  if (
    !window.confirm(
      c.tickets.length > 1
        ? `${action.confirmMany(n)}\n対象: ${view.selected.map((t) => `${repoName(t.repo)}#${t.number}`).join('、')}`
        : action.confirm,
    )
  )
    return;
  applyAll(c, deps, view, 'tidy', (t) => async () => {
    const read = deps.detailOf(t);
    if (!read)
      throw new SkipSend('相談の中身を読めていないので、片付けませんでした');
    const fresh = await rereadForSend(t, read, deps);
    const check = tidyCheck(fresh);
    if (!check.ok) {
      // 読み直した結果を、記憶に反映する（記憶が閉じた PR のままだと、更新日時が動くまで抜けられない）
      deps.accept(fresh);
      throw new SkipSend(check.reason);
    }
    const result = await action.run(t.id);
    deps.answered(ticketKey(t, read.escalation));
    deps.actions.applyClose(action, result);
    return result.labelError;
  });
}

/** 閉じた PR の相談の答え: 片付けの 3 つ。名前は片付けの操作のまま。打った文の返答が動いているあいだは押せない */
function tidyAnswers(
  c: Consultation,
  deps: ConsultDeps,
  view: ConsultState,
): HTMLElement {
  const n = view.selected.length;
  const busy = deps.flow.state().phase.kind !== 'idle' || isApplying();
  return el(
    'div',
    { class: 'cv-confirm-row' },
    ...TIDY_ACTIONS.map((a) =>
      el(
        'button',
        {
          type: 'button',
          class: 'cv-confirm',
          disabled: busy || n === 0,
          onclick: () => tidyWith(c, deps, a, view),
        },
        `${a.label}${c.tickets.length > 1 ? `（${n} 件）` : ''}`,
      ),
    ),
  );
}

/** 片付けの記憶（開いているか）。描き直しで閉じない */
const tidyOpen: OpenState = new Map();

/** 単独の相談に、控えめに出す片付け（一覧の行の「…」と同じ 3 つ）。実行中・順番待ち、閉じた Issue には出さない */
function quietTidy(c: Consultation, deps: ConsultDeps): HTMLElement | null {
  const t = c.tickets[0]!;
  // 相談の列にいるのは、本人の返答待ち（実行中・順番待ちではない）のチケットだけ
  if (c.tickets.length > 1 || !canTidy(t, false)) return null;
  return rememberedDetails(
    tidyOpen,
    c.id,
    false,
    { class: 'cv-tidy' },
    el('summary', { class: 'muted', 'data-focus': 'tidy' }, '片付ける'),
    el(
      'div',
      { class: 'cv-tidy-row' },
      ...TIDY_ACTIONS.map((a) =>
        tidyButton(a, t.id, {
          class: 'secondary small',
          disabled: deps.flow.state().phase.kind !== 'idle' || isApplying(),
          actions: deps.actions,
          failed: (m) => reportFailure(t.id, `${t.id}: ${m}`, deps.redraw),
        }),
      ),
    ),
  );
}

/** ボタンで確定する選択肢ごとの確定のボタン 1 つ。名前は選択肢の文（許可は「許可して続ける」）。打った文の返答が動いているあいだは押せない */
function confirmButtons(
  c: Consultation,
  deps: ConsultDeps,
  buttons: Escalation['options'],
  view: ConsultState,
): HTMLElement[] {
  const n = view.selected.length;
  const count = c.tickets.length > 1 ? `（${n} 件）` : '';
  // 前の答えを送っているあいだ（数秒）は、押しても送らない（answerWith）。押せる見た目のまま黙って何もしない、にしない
  const busy = deps.flow.state().phase.kind !== 'idle' || isApplying();
  return buttons.map((o) =>
    el(
      'button',
      {
        type: 'button',
        class: 'cv-confirm',
        disabled: busy || n === 0,
        'data-focus': `answer:${o.number}`,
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
            'data-key': `consult-review:${t.id}:${review}`,
            onkeydown: preventEnterRepeat,
            onclick: () => deps.openReview({ ticket: t, pullRequests: prs }),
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

function checkBox(
  t: Ticket,
  detail: ConsultDetail | undefined,
  view: ConsultState,
  deps: ConsultDeps,
  kind: 'answer' | 'tidy',
): HTMLElement {
  return el('input', {
    type: 'checkbox',
    'data-focus': kind + '-check:' + t.id,
    'aria-label': `#${t.number} ${kind === 'answer' ? 'にも答える' : 'も片付ける'}`,
    checked: view.selected.includes(t),
    onchange: (e: Event) => {
      if ((e.target as HTMLInputElement).checked) deps.unchecked.delete(t.id);
      else if (detail) deps.unchecked.set(t.id, detail.escalation.id);
      deps.redraw();
    },
  });
}

/** まとめた相談の、チケットごとの行。閉じた PR では閉じられた事実だけを添える */
function bundleList(
  c: Consultation,
  deps: ConsultDeps,
  view: ConsultState,
  details: (ConsultDetail | undefined)[],
): HTMLElement {
  const facts = c.closed ? [] : lineFacts(c.group, details);
  return el(
    'ul',
    { class: 'consult-tickets' },
    ...c.tickets.map((t, i) => {
      const box = checkBox(
        t,
        details[i],
        view,
        deps,
        c.closed ? 'tidy' : 'answer',
      );
      const lead = el('label', { class: 'consult-check' }, box);
      if (c.closed) {
        const pr = closedPrOf(deps.reasonOf(t), details[i]);
        return ticketLine(t, lead, pr ? [closedPrHeadline(pr)] : []);
      }
      return ticketLine(
        t,
        lead,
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
          for (const t of c.tickets) deps.unchecked.delete(t.id);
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

/** 背景: 分身の説明、背景の文、おすすめの理由、事前の検討、見てほしいもの。無ければ出さない */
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
    c.tickets.length === 1 && d ? perspectivesBlock(d.parsed) : null,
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
  return [openPr, ...confirm].filter((n): n is HTMLElement => n !== null);
}

/** 決めるのに要ること: 選択肢。マージと許可でなければ、決める材料と確定のボタンもここ（マージと許可は、背景のあとの枠に置く） */
function needSection(
  c: Consultation,
  deps: ConsultDeps,
  input: OptionInput,
  first: ConsultDetail,
  options: Escalation['options'],
  permitHidden: boolean,
  gate: { body: HTMLElement[]; foot: HTMLElement[] },
): HTMLElement {
  const { parsed } = first;
  const target = replyTarget(c, deps);
  const reason = deps.reasonOf(c.tickets[0]!);
  const bundle = c.tickets.length > 1;
  const framed = markOf(c.group) === 'gate';
  return section(
    '決めるのに要ること',
    options.length
      ? el(
          'ol',
          { class: 'cv-options' },
          ...options.map((o) => optionLine(o, deps, input, target, reason)),
        )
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

/** マージと許可の枠: 決める材料（PR、操作の全文）と、確定のボタン。いちばん最後に置く */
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

/** 閉じた PR の相談: マージを聞かず、事実を言って、チケットの片付けを答えにする。マージの選択肢・ボタン・枠は出さない */
function closedView(
  c: Consultation,
  deps: ConsultDeps,
  details: (ConsultDetail | undefined)[],
  view: ConsultState,
): HTMLElement {
  const title = titleOf(c, deps);
  const bundle = c.tickets.length > 1;
  return el(
    'section',
    { class: 'cv judgement' },
    headLine(c, deps),
    el('h3', { class: 'cv-title', title }, title),
    c.why ? el('p', { class: 'cv-why' }, c.why) : null,
    bundle
      ? bundleList(c, deps, view, details)
      : prFacts(details[0], c.tickets[0]!, deps),
    section('どうしますか？', tidyAnswers(c, deps, view)),
    bundle ? splitButton(c, deps) : null,
    // 閉じた PR の相談は、片付けが答えとして出ているので、控えめな片付けは足さない
  );
}

export function consultationView(
  c: Consultation | undefined,
  deps: ConsultDeps,
  /** ホームのカードでは、単独の相談に片付けを控えめに出す（チケットの面には、面の下に片付けがある） */
  opts: OptionInput & { tidy?: boolean },
): HTMLElement | null {
  if (!c) return null;
  const details = c.tickets.map((t) => deps.detailOf(t));
  const first = details[0];
  // 表示した件数と、確認・読み直しの後に送る相手を揃える。単独の間は印を使わない。
  const view: ConsultState = { selected: [], left: [] };
  c.tickets.forEach((t, i) => {
    const omitted = deps.unchecked.get(t.id);
    if (
      c.tickets.length > 1 &&
      omitted !== undefined &&
      omitted === details[i]?.escalation.id
    )
      view.left.push(t);
    else view.selected.push(t);
  });
  if (c.closed) return closedView(c, deps, details, view);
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
  const framed = markOfConsult(c) === 'gate';
  return el(
    'section',
    { class: `cv ${markOfConsult(c)}` },
    headLine(c, deps),
    el('h3', { class: 'cv-title', title }, title),
    c.why ? el('p', { class: 'cv-why' }, c.why) : null,
    c.tickets.length > 1 ? bundleList(c, deps, view, details) : null,
    first
      ? needSection(c, deps, opts, first, options, hidden, gate)
      : unreadNote(c, deps),
    backgroundSection(c, details, options),
    framed ? gateFrame(gate) : null,
    c.tickets.length > 1 ? splitButton(c, deps) : null,
    opts.tidy ? quietTidy(c, deps) : null,
  );
}
