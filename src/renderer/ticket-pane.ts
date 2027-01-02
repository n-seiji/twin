import {
  type RunEvent,
  type Stage,
  type Ticket,
  type TicketComment,
  type TicketDetail,
  type TicketKind,
} from '../shared/types';
import type { TicketPriority } from '../shared/priority';
import { kindMark } from './kind-mark';
import { priorityLine } from './priority-view';
import { askGroupOf } from '../shared/ask-group';
import { closedPrOf } from './closed-pr';
import { commentBody, pullRequestSection } from './body-view';
import {
  applyingView,
  consultationView,
  isApplyingTicket,
  replyTarget,
  reportNotice,
  showsPullRequests,
  ticketKey,
  type ConsultDeps,
} from './consult-view';
import type { Consultation } from './consultation-queue';
import {
  chatScroll,
  followBottom,
  chatPreview,
  entryViews,
  type ConversationDeps,
} from './conversation-view';
import {
  focusByKey,
  keyboardClick,
  clear,
  el,
  errorText,
  rememberedDetails,
  type OpenState,
} from './dom';
import { answeredFor, stationName } from './home';
import { currentMark, markEl, stageMarks } from './stage-mark';
import { TIDY_ACTIONS, canTidy, type TicketActions } from './ticket-tidy';
import { tidyButton } from './tidy-button';
import { ticketLabel, type RowState } from './ticket-list';
import { currentKinds } from './kinds';
import { commentAuthorLabel, shortTime, summarizeJourney } from './journey';
import type { AutoWait } from './ci-wait';
import { stationRecords } from './record';
import { UNQUEUE_LABEL, type Phase } from './run-state';
import { recordView } from './record-view';
import { currentEscalation, parseEscalation } from './escalation-view';
import { replyBox } from './reply-box';
import { reviewEntryButton, reviewEntryLabel } from './review-entry';
import { stripMarkers } from './run-view';
import { summaryBlock } from './summary-view';
import { ticketStatus } from './ticket-status';

/** チケットの一覧の右の面（選んだチケット 1 件）の描画。値は必ず textContent で入れる */

const KIND_CHANGE_CONFIRM =
  '種類を変えると、段階を組み直して進め直します。変えますか？';

/** 閉じる 2 つと、任せるのをやめる（面の「閉じる」は面を閉じるだけ） */
function tidySection(t: Ticket, running: boolean, actions: TicketActions) {
  if (!canTidy(t, running)) return null;
  const section = el('section', { class: 'pane-tidy' });
  const redraw = () =>
    clear(
      section,
      ...TIDY_ACTIONS.map((a) =>
        tidyButton(a, t.id, { class: 'secondary small', actions }),
      ),
    );
  redraw();
  return { section, redraw };
}

/** 種類の選択。選び直すと手順が変わるので、確かめてから変える。実行中は変えられない。種類が無い（振り分け前の）チケットには出さない */
function kindSelect(t: Ticket, running: boolean, actions: TicketActions) {
  if (!t.kind) return null;
  const select = el(
    'select',
    {
      class: 'kind-tag',
      'aria-label': '種類',
      onchange: () => {
        if (!window.confirm(KIND_CHANGE_CONFIRM)) {
          select.value = t.kind ?? '';
          return;
        }
        void actions
          .changeKind(t.id, select.value as TicketKind)
          .catch((e: unknown) => {
            window.alert(errorText(e));
          });
      },
    },
    ...currentKinds().map((k) => el('option', { value: k.id }, k.name)),
  );
  const redraw = () => {
    const pending = actions.pendingKind(t.id);
    select.disabled = running || pending !== undefined;
    select.value = pending ?? t.kind ?? '';
  };
  redraw();
  return { select, redraw };
}

/** Issue 本人の文章（依頼）。長いときは数行で畳み、「全文を読む」で開く */
function requestSection(
  body: string,
  openState: OpenState,
  key: string,
): HTMLElement {
  const text = stripMarkers(body);
  // 本人が全文を開いていたら、描き直しても開いたままにする
  const expanded = openState.get(key) === true;
  const box = el(
    'div',
    { class: expanded ? 'request-body' : 'request-body clamped' },
    text ? commentBody(text) : el('p', { class: 'muted' }, '本文はありません'),
  );
  const toggle = el(
    'button',
    {
      type: 'button',
      class: 'link more',
      hidden: !expanded,
      onclick: () => {
        const folded = box.classList.toggle('clamped');
        openState.set(key, !folded);
        toggle.textContent = folded ? '全文を読む' : '閉じる';
      },
    },
    expanded ? '閉じる' : '全文を読む',
  );
  // 描いたあとで高さを測り、はみ出すときだけ畳んで見せる
  if (!expanded)
    requestAnimationFrame(() => {
      if (box.scrollHeight > box.clientHeight + 1) toggle.hidden = false;
      else box.classList.remove('clamped');
    });
  return el(
    'section',
    { class: 'request' },
    el('h3', {}, 'Issue の本文'),
    box,
    toggle,
  );
}

function commentItem(c: TicketComment): HTMLElement {
  const kind = c.marker?.kind;
  return el(
    'li',
    {
      class: `comment${c.byTwin ? ' twin' : ' human'}${kind ? ` kind-${kind}` : ''}`,
    },
    el(
      'div',
      { class: 'row between muted' },
      el('span', {}, commentAuthorLabel(c)),
      el('time', {}, shortTime(c.createdAt)),
    ),
    commentBody(stripMarkers(c.body)),
    kind === 'decision'
      ? el(
          'div',
          { class: 'muted' },
          `賛成 ${c.thumbsUp} ・ 反対 ${c.thumbsDown}`,
        )
      : null,
  );
}

const openLink = (label: string, url: string) =>
  el(
    'a',
    {
      href: '#',
      'data-key': url,
      onclick: (e: Event) => {
        e.preventDefault();
        void window.twin.openGitHub(url);
      },
    },
    label,
  );

/** そのチケットの段階の線。通った段階は塗り、いまの段階は印が変わり、これからの段階は中空 */
function stageLine(t: Ticket, state: RowState): HTMLElement {
  return el(
    'ol',
    { class: 'pane-line' },
    ...stageMarks(t, state).map(({ stage, mark }) =>
      el(
        'li',
        { class: mark === 'passed' ? 'done' : mark === 'todo' ? '' : 'cur' },
        markEl(mark, stage),
        stationName(stage, t.kind, currentKinds()),
      ),
    ),
  );
}

export interface PaneArgs {
  detail: TicketDetail;
  /** 一覧と同じ読み方の、このチケットの状態 */
  state: RowState;
  events: () => RunEvent[];
  started: boolean;
  failed: () => boolean;
  runNote: () => string;
  /** CI の結果、またはマージできるかの判定を待って止まっているか */
  autoWait: AutoWait | undefined;
  /** 動いているか、順番を待っているか（実行の状態から。Issue を閉じたあとも動いていることがある） */
  phase: Phase | undefined;
  /** 開閉の記憶（描き直しても保つ） */
  openState: OpenState;
  /** 答えを渡したばかりの相談か（一覧を読み直すまでのあいだ、また出さない） */
  answered: (key: string) => boolean;
  /** 前に描いた答える欄。同じ相談なら作り直さず、これを使う（書きかけの返答を消さない） */
  previousConsult: PaneConsult | undefined;
  /** 相談の表示と、会話の描画の道具（ホームと同じもの） */
  consult: ConsultDeps;
  conversation: ConversationDeps;
  close: (keyboard: boolean) => void;
  start: () => void;
  stop: () => void;
  /** 優先度を記録したあと。一覧の持っている値に当てる（読み直さない） */
  prioritySaved: (id: string, priority: TicketPriority) => void;
  /** 「PR を見る」画面を開く */
  openReview: () => void;
}

/** 本人の返答待ちのときの、相談の表示（面の本文の中）と、文を打つ欄（面の下） */
export interface PaneConsult {
  box: ReturnType<typeof replyBox>;
  /** どの相談の答える欄か。同じなら、描き直しても同じ欄を使う */
  key: string;
  /** 文で答えるときの相談の鍵（reply-flow の ReplyTarget.key と同じ） */
  targetKey: string;
  node: HTMLElement;
  foot: HTMLElement;
  /** 会話や答えの状態が変わったので、相談の表示を作り直す（打ちかけの文は、foot に残る） */
  redraw: () => void;
}

export interface Pane {
  phase: Phase | undefined;
  detail: TicketDetail;
  root: HTMLElement;
  body: HTMLElement;
  consult: PaneConsult | undefined;
  runButton: HTMLButtonElement | undefined;
  redrawRunNote: () => void;
  redrawActions: () => void;
  /** 実行の記録が増えたので、段階の記録を作り直す */
  redrawRecord: () => void;
}

/** 面を描き直しても、相談の欄を引き継ぐときは購読も録音も保つ。 */
export function replacePane(
  previous: Pane | undefined,
  next?: Pane,
): Pane | undefined {
  if (previous?.consult && previous.consult.box !== next?.consult?.box)
    previous.consult.box.dispose();
  return next;
}

/** どの相談の答える欄か。同じなら、描き直しても同じ欄を使う */
const consultKeyOf = (detail: TicketDetail): string =>
  JSON.stringify([
    detail.ticket.id,
    currentEscalation(detail.comments)?.id,
    currentEscalation(detail.comments)?.body,
    detail.permit,
    detail.operations,
    detail.pullRequests,
    detail.canOpenPullRequest,
  ]);

/** 面のチケットの、いまの確認を読み込み済みの相談の形にする */
function readConsult(detail: TicketDetail, escalation: TicketComment) {
  return {
    escalation,
    parsed: parseEscalation(escalation.body),
    pullRequests: detail.pullRequests,
    permit: detail.permit,
    operations: detail.operations,
    canOpenPullRequest: detail.canOpenPullRequest,
  };
}

/**
 * 面の相談の中身（答えている最中ならその進み具合、そうでなければ相談）と、そのあとの発言、いま分身がしていること。
 * 相談の後ろには、この相談の動きだけを出す
 */
function paneConsultNodes(
  box: PaneConsult['box'],
  c: Consultation,
  deps: ConsultDeps,
  target: ReturnType<typeof replyTarget>,
  conversation: ConversationDeps,
  redraw: () => void,
): (Node | null)[] {
  const { entries } = deps.flow.state();
  const at = target
    ? Math.min(deps.flow.anchor(target.key), entries.length)
    : entries.length;
  const ticket = c.tickets[0]!;
  return [
    reportNotice(redraw, ticket.id),
    isApplyingTicket(ticket.id)
      ? applyingView()
      : consultationView(c, deps, { place: 'pane', box }),
    ...entryViews(entries.slice(at), conversation),
    target ? chatPreview(deps.flow, target.key) : null,
  ];
}

/** 面に出す相談 1 つ。ホームと同じ表示と、同じ文の流れ（1 つの入力は面の下に置く） */
function consultSection(
  args: PaneArgs,
  answering: boolean,
): PaneConsult | undefined {
  if (!answering) return undefined;
  const { detail, previousConsult, conversation } = args;
  const key = consultKeyOf(detail);
  if (previousConsult?.key === key) return previousConsult;
  const t = detail.ticket;
  const escalation = currentEscalation(detail.comments);
  if (!escalation) return undefined;
  const reason = escalation.marker?.attrs.reason;
  const read = readConsult(detail, escalation);
  const c: Consultation = {
    id: t.id,
    tickets: [t],
    group: askGroupOf(reason),
    closed: closedPrOf(reason, read) !== undefined,
    why: '',
    deferred: false,
  };
  const box =
    previousConsult?.targetKey === ticketKey(t, escalation)
      ? previousConsult.box
      : replyBox(args.consult.flow, '返事を書く', 'pane');
  const deps: ConsultDeps = {
    ...args.consult,
    detailOf: (x) => (x.id === t.id ? read : args.consult.detailOf(x)),
    reasonOf: () => reason,
    // 答えたあとに別のチケットを開いていると、この面はもう画面に無い。いま出ている面も描き直す
    redraw: () => {
      redraw();
      args.consult.redraw();
    },
  };
  const target = replyTarget(c, deps);
  const slot = el('div', { class: 'consult-slot' });
  const redraw = () => {
    const scroll = slot.closest<HTMLElement>('.pane-body');
    const { phase } = deps.flow.state();
    const busy =
      phase.kind === 'busy' &&
      phase.place === 'pane' &&
      phase.key === target?.key;
    const active = document.activeElement;
    const focus =
      active instanceof HTMLElement && slot.contains(active)
        ? active.dataset.focus
        : undefined;
    clear(
      slot,
      ...paneConsultNodes(box, c, deps, target, conversation, redraw),
    );
    if (focus) focusByKey(slot, [focus]);
    // 答えている最中は、どの相談にも向けない（打った文は「分身に聞く」へ）
    box.update({
      scope: isApplyingTicket(t.id)
        ? { kind: 'none' }
        : target
          ? { kind: 'ready', target }
          : { kind: 'loading' },
    });
    if (scroll && busy && chatScroll(scroll).following) followBottom(scroll);
  };
  redraw();
  return {
    key,
    box,
    targetKey: target?.key ?? ticketKey(t, escalation),
    node: el('section', { class: 'pane-consult' }, slot),
    foot: el('div', { class: 'pane-foot' }, box.root),
    redraw,
  };
}

export function paneHead(
  t: Ticket,
  state: RowState,
  close: (keyboard: boolean) => void,
  ...belowTitle: HTMLElement[]
): HTMLElement {
  return el(
    'header',
    { class: 'pane-head' },
    el(
      'div',
      { class: 'pane-meta' },
      kindMark(t.kind),
      el('span', { class: 'pane-id' }, ticketLabel(t)),
      openLink('Issue', t.url),
      el(
        'button',
        {
          type: 'button',
          class: 'secondary small pane-close',
          'data-key': 'pane-close',
          onclick: (event) => close(keyboardClick(event)),
        },
        '閉じる',
      ),
    ),
    el('h2', { class: 'ticket-title' }, t.title),
    ...belowTitle,
    stageLine(t, state),
  );
}

function detailHead(
  args: PaneArgs,
  kind: HTMLSelectElement | undefined,
  runControl: HTMLElement | undefined,
  runNote: HTMLElement,
  /** 本人の答えを渡した後で、まだ実行が始まっていない（相談は隠している） */
  answered: boolean,
  /** 閉じた PR のマージ確認に答えているところ */
  closedPr: boolean,
): HTMLElement {
  const { detail } = args;
  const t = detail.ticket;
  const priority = priorityLine(t, (p) => args.prioritySaved(t.id, p));
  priority.prepend(
    ...(kind ? [kind] : []),
    ...detail.pullRequests.map((p) => openLink(`PR #${p.number}`, p.url)),
    ...(t.state === 'closed' ? [el('span', {}, '閉じています')] : []),
  );
  const summary = summaryBlock(
    detail.summary,
    ticketStatus({
      ticket: t,
      phase: args.phase,
      autoWait: args.autoWait,
      pullRequests: detail.pullRequests,
      askReason: currentEscalation(detail.comments)?.marker?.attrs.reason,
      answered,
      closedPr,
      kinds: currentKinds(),
    }),
  );
  const head = paneHead(t, args.state, args.close, priority, summary);
  head.append(el('div', { class: 'row run-row' }, runControl, runNote));
  return head;
}

function paneBody(
  args: PaneArgs,
  record: HTMLElement,
  consult: HTMLElement | undefined,
  prsInConsult: boolean,
  tidy: HTMLElement | undefined,
): HTMLElement {
  const { detail, openState } = args;
  const t = detail.ticket;
  const journey = summarizeJourney(
    t,
    detail.comments,
    detail.pullRequests,
    currentKinds(),
  );
  return el(
    'div',
    { class: 'pane-body' },
    consult ?? null,
    // 固定の頭には置かない。3〜6 行あり、狭い面では相談を読める高さを削る
    journey.length
      ? el(
          'section',
          { class: 'journey-box' },
          el('h3', {}, 'ここまでの流れ'),
          el(
            'ul',
            { class: 'journey' },
            ...journey.map((l) => el('li', {}, l)),
          ),
        )
      : null,
    requestSection(t.body, openState, `${t.id}:request`),
    record,
    // マージの相談に答えるときは、PR は相談の中に出している
    pullRequestSection(
      prsInConsult ? [] : detail.pullRequests,
      detail.pullRequestErrors,
    ),
    detail.comments.length
      ? rememberedDetails(
          openState,
          `${t.id}:comments`,
          false,
          { class: 'pane-comments' },
          el('summary', {}, `Issue のコメント ${detail.comments.length} 件`),
          el('ol', { class: 'comments' }, ...detail.comments.map(commentItem)),
        )
      : null,
    tidy,
  );
}

export function ticketPane(args: PaneArgs): Pane {
  const { detail, events } = args;
  const running = args.phase !== undefined;
  const t = detail.ticket;
  const escalation = currentEscalation(detail.comments);
  // 実行中と順番待ちは、Issue のラベルがまだ残っていても答えさせない。答えを渡した相談は、読み直すまでのあいだも、アプリを開き直したあとも出さない
  const waitingForOwner = t.state === 'open' && t.needsHuman && !running;
  const answered = Boolean(
    answeredFor(t, escalation?.id) ||
    (escalation && args.answered(ticketKey(t, escalation))),
  );
  const answering = waitingForOwner && !answered;

  const runNote = el(
    'span',
    { class: 'muted', role: 'status' },
    args.runNote(),
  );
  const redrawRunNote = () => {
    runNote.textContent = args.runNote();
  };
  const runButton =
    running || t.stage === 'done' || t.state === 'closed' || answering
      ? undefined
      : el(
          'button',
          { type: 'button', onclick: args.start },
          // 答えを投稿済みなら、まだ一度も動いていなくても、始めるのではなく、その答えから続ける
          args.started || answered ? '続きを進める' : '始める',
        );
  const stopButton = el(
    'button',
    { type: 'button', class: 'danger', onclick: args.stop },
    // 順番待ちのものは、動いていないので「中止」ではなく、順番から外すと言う
    args.phase === 'queued' ? UNQUEUE_LABEL : '中止',
  );

  const consult = consultSection(args, answering);
  const record = recordView({
    ticketId: t.id,
    kind: t.kind,
    kinds: currentKinds(),
    records: () => stationRecords(t, detail.comments, events()),
    markOf: (stage: Stage | undefined, current: boolean) =>
      stageMarks(t, args.state).find((m) => m.stage === stage)?.mark ??
      (current ? currentMark(args.state) : 'passed'),
    running: () => args.phase === 'running',
    // 相談を出していないのに畳むと、開いているものが 1 つも無くなる
    asking: Boolean(consult),
    started: args.started,
    failed: args.failed,
    openState: args.openState,
    action: (stage) => {
      const label = reviewEntryLabel(t, detail.pullRequests, currentKinds());
      return stage === 'review' && label
        ? el(
            'div',
            { class: 'rec-action' },
            reviewEntryButton(t.id, label, args.openReview),
          )
        : null;
    },
  });
  const reason = escalation?.marker?.attrs.reason;
  const group = askGroupOf(reason);
  const closedPr =
    answering &&
    Boolean(escalation) &&
    closedPrOf(reason, readConsult(detail, escalation!)) !== undefined;
  const kind = kindSelect(t, running, args.consult.actions);
  // 閉じた PR の相談では片付けが答えになっているので、面の下には重ねて出さない。
  const tidy = closedPr ? null : tidySection(t, running, args.consult.actions);
  const body = paneBody(
    args,
    record.root,
    consult?.node,
    Boolean(consult) && showsPullRequests(group),
    tidy?.section,
  );

  return {
    phase: args.phase,
    detail,
    root: el(
      'div',
      { class: 'pane-ticket' },
      detailHead(
        args,
        kind?.select,
        running ? stopButton : runButton,
        runNote,
        waitingForOwner && answered,
        closedPr,
      ),
      body,
      consult?.foot,
    ),
    body,
    consult,
    runButton,
    redrawRunNote,
    redrawActions: () => {
      kind?.redraw();
      tidy?.redraw();
      redrawRunNote();
    },
    redrawRecord: record.redraw,
  };
}
