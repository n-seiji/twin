import {
  type CloseReason,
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
import { entryViews, type ConversationDeps } from './conversation-view';
import { currentMark, type Row } from './diagram';
import { markEl } from './diagram-view';
import { clear, el, errorText, rememberedDetails, type OpenState } from './dom';
import { answeredFor, stationName } from './home';
import { currentKinds } from './kinds';
import { commentAuthorLabel, shortTime, summarizeJourney } from './journey';
import type { AutoWait } from './ci-wait';
import { stationRecords } from './record';
import { UNQUEUE_LABEL, type Phase } from './run-state';
import { recordView } from './record-view';
import { currentEscalation, parseEscalation } from './escalation-view';
import { replyBox } from './reply-box';
import { reviewEntryLabel } from './review-entry';
import { stripMarkers } from './run-view';
import { summaryBlock } from './summary-view';
import { ticketStatus } from './ticket-status';

/** ダイヤの右の面（選んだチケット 1 件）の描画。値は必ず textContent で入れる */

const KIND_CHANGE_CONFIRM =
  '種類を変えると、段階を組み直して進め直します。変えますか？';

/** 片付けの操作 1 つ。確かめてから行い、失敗したら理由を出す。成功したら読み直す */
function tidyButton(
  label: string,
  confirm: string,
  act: () => Promise<unknown>,
  refresh: () => void,
): HTMLElement {
  const button = el(
    'button',
    {
      type: 'button',
      class: 'secondary small',
      onclick: () => {
        if (!window.confirm(confirm)) return;
        button.disabled = true;
        act().then(refresh, (e: unknown) => {
          button.disabled = false;
          window.alert(errorText(e));
        });
      },
    },
    label,
  );
  return button;
}

/** 閉じる 2 つと、任せるのをやめる。実行中・順番待ちのチケットと、閉じた Issue には出さない（面の「閉じる」は面を閉じるだけ） */
function tidySection(t: Ticket, running: boolean, refresh: () => void) {
  if (running || t.state === 'closed') return null;
  const close = (label: string, reason: CloseReason, confirm: string) =>
    tidyButton(
      label,
      confirm,
      () => window.twin.closeTicket(t.id, reason),
      refresh,
    );
  return el(
    'section',
    { class: 'pane-tidy' },
    close(
      '完了にして閉じる',
      'completed',
      'この Issue を、完了にして GitHub で閉じます。閉じますか？',
    ),
    close(
      'やらないで閉じる',
      'not_planned',
      'この Issue を、やらないことにして GitHub で閉じます。閉じますか？',
    ),
    tidyButton(
      '任せるのをやめる',
      '分身はこの Issue を扱わなくなります。Issue は開いたままです。やめますか？',
      () => window.twin.releaseTicket(t.id),
      refresh,
    ),
  );
}

/** 種類の選択。選び直すと手順が変わるので、確かめてから変える。実行中は変えられない。種類が無い（振り分け前の）チケットには出さない */
function kindSelect(
  t: Ticket,
  running: boolean,
  refresh: () => void,
): HTMLElement | null {
  if (!t.kind) return null;
  const select = el(
    'select',
    {
      class: 'kind-tag',
      'aria-label': '種類',
      disabled: running,
      onchange: () => {
        if (!window.confirm(KIND_CHANGE_CONFIRM)) {
          select.value = t.kind ?? '';
          return;
        }
        select.disabled = true;
        window.twin
          .setTicketKind(t.id, select.value as TicketKind)
          .then(refresh, (e: unknown) => {
            select.value = t.kind ?? '';
            select.disabled = false;
            window.alert(errorText(e));
          });
      },
    },
    ...currentKinds().map((k) => el('option', { value: k.id }, k.name)),
  );
  select.value = t.kind;
  return select;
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
      onclick: (e: Event) => {
        e.preventDefault();
        void window.twin.openGitHub(url);
      },
    },
    label,
  );

/** そのチケットの駅の線。通った駅は塗り、いまの駅は印が変わり、これからの駅は中空 */
function stationLine(row: Row): HTMLElement {
  const kind = row.ticket.kind;
  return el(
    'ol',
    { class: 'pane-line' },
    ...row.cells
      .filter((c) => c.mark)
      .map((c) =>
        el(
          'li',
          {
            class:
              c.mark === 'passed' ? 'done' : c.mark === 'todo' ? '' : 'cur',
          },
          markEl(c.mark!, c.stage),
          stationName(c.stage, kind, currentKinds()),
        ),
      ),
  );
}

export interface PaneArgs {
  detail: TicketDetail;
  row: Row;
  events: () => RunEvent[];
  started: boolean;
  runNote: string;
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
  close: () => void;
  start: () => void;
  stop: () => void;
  /** 種類を変えたあと、閉じたあと、任せるのをやめたあと、読み直す */
  refresh: () => void;
  /** 優先度を記録したあと。一覧の持っている値に当てる（読み直さない） */
  prioritySaved: (id: string, priority: TicketPriority) => void;
  /** 「PR を見る」画面を開く */
  openReview: () => void;
}

/** 本人の返答待ちのときの、相談の表示（面の本文の中）と、文を打つ欄（面の下） */
export interface PaneConsult {
  /** どの相談の答える欄か。同じなら、描き直しても同じ欄を使う */
  key: string;
  /** 文で答えるときの相談の鍵（reply-flow の ReplyTarget.key と同じ） */
  targetKey: string | undefined;
  node: HTMLElement;
  foot: HTMLElement;
  /** 会話や答えの状態が変わったので、相談の表示を作り直す（打ちかけの文は、foot に残る） */
  redraw: () => void;
}

export interface Pane {
  root: HTMLElement;
  body: HTMLElement;
  consult: PaneConsult | undefined;
  runButton: HTMLButtonElement | undefined;
  runNote: HTMLElement;
  /** 実行の記録が増えたので、駅の記録を作り直す */
  redrawRecord: () => void;
}

/** どの相談の答える欄か。同じなら、描き直しても同じ欄を使う */
const consultKeyOf = (detail: TicketDetail): string =>
  JSON.stringify([
    detail.ticket.id,
    currentEscalation(detail.comments)?.id,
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
    isApplyingTicket(ticket.id) ? applyingView() : consultationView(c, deps),
    ...entryViews(entries.slice(at), conversation),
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
    why: '',
    deferred: false,
  };
  const box = replyBox(args.consult.flow, '返事を書く', 'pane');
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
    clear(slot, ...paneConsultNodes(c, deps, target, conversation, redraw));
    // 答えている最中は、どの相談にも向けない（打った文は「分身に聞く」へ）
    box.update({
      scope: isApplyingTicket(t.id)
        ? { kind: 'none' }
        : target
          ? { kind: 'ready', target }
          : { kind: 'loading' },
    });
  };
  redraw();
  return {
    key,
    targetKey: target?.key ?? ticketKey(t, escalation),
    node: el('section', { class: 'pane-consult' }, slot),
    foot: el('div', { class: 'pane-foot' }, box.root),
    redraw,
  };
}

function paneHead(
  args: PaneArgs,
  runControl: HTMLElement | undefined,
  runNote: HTMLElement,
  /** 本人の答えを渡した後で、まだ実行が始まっていない（相談は隠している） */
  answered: boolean,
): HTMLElement {
  const { detail, row } = args;
  const running = args.phase !== undefined;
  const t = detail.ticket;
  return el(
    'header',
    { class: 'pane-head' },
    el(
      'div',
      { class: 'pane-meta' },
      kindMark(t.kind),
      el('span', { class: 'pane-id' }, row.label),
      kindSelect(t, running, args.refresh),
      openLink('Issue', t.url),
      ...detail.pullRequests.map((p) => openLink(`PR #${p.number}`, p.url)),
      t.state === 'closed' ? el('span', {}, '閉じています') : null,
      el(
        'button',
        {
          type: 'button',
          class: 'secondary small pane-close',
          onclick: args.close,
        },
        '閉じる',
      ),
    ),
    el('h2', { class: 'ticket-title' }, t.title),
    priorityLine(t, (p) => args.prioritySaved(t.id, p)),
    summaryBlock(
      detail.summary,
      ticketStatus({
        ticket: t,
        phase: args.phase,
        autoWait: args.autoWait,
        pullRequests: detail.pullRequests,
        askReason: currentEscalation(detail.comments)?.marker?.attrs.reason,
        answered,
        kinds: currentKinds(),
      }),
    ),
    stationLine(row),
    el('div', { class: 'row run-row' }, runControl, runNote),
  );
}

function paneBody(
  args: PaneArgs,
  record: HTMLElement,
  consult: HTMLElement | undefined,
  prsInConsult: boolean,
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
    tidySection(t, args.phase !== undefined, args.refresh),
  );
}

export function ticketPane(args: PaneArgs): Pane {
  const { detail, row, events } = args;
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

  const runNote = el('span', { class: 'muted' }, args.runNote);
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
      row.cells.find((c) => c.stage === stage)?.mark ??
      (current ? currentMark(row.state) : 'passed'),
    running: () => args.phase === 'running',
    // 相談を出していないのに畳むと、開いているものが 1 つも無くなる
    asking: Boolean(consult),
    started: args.started,
    openState: args.openState,
    action: (stage) => {
      const label = reviewEntryLabel(t, detail.pullRequests, currentKinds());
      return stage === 'review' && label
        ? el(
            'div',
            { class: 'rec-action' },
            el(
              'button',
              {
                type: 'button',
                class: 'secondary small',
                onclick: args.openReview,
              },
              label,
            ),
          )
        : null;
    },
  });
  const group = askGroupOf(escalation?.marker?.attrs.reason);
  const body = paneBody(
    args,
    record.root,
    consult?.node,
    Boolean(consult) && showsPullRequests(group),
  );

  return {
    root: el(
      'div',
      { class: 'pane-ticket' },
      paneHead(
        args,
        running ? stopButton : runButton,
        runNote,
        waitingForOwner && answered,
      ),
      body,
      consult?.foot,
    ),
    body,
    consult,
    runButton,
    runNote,
    redrawRecord: record.redraw,
  };
}
