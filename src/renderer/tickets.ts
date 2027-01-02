import { withPriority, type TicketPriority } from '../shared/priority';
import {
  CORE_STOPPED,
  type RunEvent,
  type RunState,
  type Ticket,
  type TicketDetail,
} from '../shared/types';
import { briefingOf, budgetMessage } from './briefing';
import { closedPrOf } from './closed-pr';
import { mountHome } from './home-view';
import {
  answeredFor,
  createConsultPositions,
  isWaiting,
  needsOwner,
} from './home';
import {
  createReplyFlow,
  type FlowChange,
  type Place,
  type ReplyFlow,
} from './reply-flow';
import {
  chatScroll,
  followBottom,
  updateChatPreview,
  type ConversationDeps,
} from './conversation-view';
import {
  isApplying,
  clearFailure,
  reportFailure,
  updateFailure,
  replyTarget,
  ticketKey,
  type ConsultDeps,
} from './consult-view';
import {
  EMPTY_MEMORY,
  deferConsultation,
  pinFirst,
  separateTickets,
} from './consultation-queue';
import { createConsultLoader } from './consult-loader';
import { currentEscalation, parseEscalation } from './escalation-view';
import {
  clear,
  el,
  errorText,
  focusByKey,
  restoreFocus,
  type OpenState,
} from './dom';
import {
  AUTO_WAIT_TEXT,
  autoWaitOf,
  ciWaitStep,
  attemptCiStart,
  type AutoWait,
  type CiWatch,
} from './ci-wait';
import { latestWins, shouldRedrawDetail } from './latest';
import { newTaskForm } from './new-task-form';
import {
  buildTicketList,
  stoppedRows,
  countsOf,
  rowStateOf,
  type ListContext,
} from './ticket-list';
import { createTicketListView } from './ticket-list-view';
import { paneResizeHandle } from './pane-resize';
import { afterClose, createTicketActions } from './ticket-tidy';
import {
  createPaneRefresh,
  createTicketDetails,
  type DetailPreview,
  sameDetail,
  shouldRefreshPane,
  withLatestPriority,
} from './ticket-details';
import { paneHead, replacePane, ticketPane, type Pane } from './ticket-pane';
import { currentKinds, loadDefinitions } from './kinds';
import { onScreen } from './on-screen';
import { isShownAt } from './place-shown';
import type { ReviewPreview } from './review-entry';
import { createReviewWiring } from './review-wiring';
import {
  NO_RUNS,
  QUEUED_TEXT,
  isActive,
  isRunning,
  phaseOf,
  stoppedBetween,
  startedBetween,
  withEnding,
  type Phase,
} from './run-state';
import {
  runResultText,
  runFailed,
  createPaneUpdates,
  createRunRecords,
  type RecordEvent,
} from './run-view';
import {
  loadConsultIds,
  loadView,
  reviewFromHash,
  saveConsultIds,
  saveView,
  ticketFromHash,
  ticketHash,
  type ViewId,
} from './view-state';

/** チケットの一覧と、ホーム・チケットの画面（仕様書 15 章）。データは GitHub Issue からだけ得る */

const AUTO_REFRESH_MS = 60_000;
const events = createRunRecords();
let runState: RunState = NO_RUNS;
/** 実行中のチケットを画面が見始めた時刻（ISO）。アプリを開く前から動いていたものは、見始めた時刻になる */
const runningSince = new Map<string, string>();
const updateRunState = (s: RunState): void => {
  for (const { ticket } of s.active)
    if (!isActive(runState, ticket)) events.begin(ticket);
  runState = s;
  for (const id of runningSince.keys())
    if (!isRunning(s, id)) runningSince.delete(id);
  for (const { ticket, phase } of s.active)
    if (phase === 'running' && !runningSince.has(ticket))
      runningSince.set(ticket, new Date().toISOString());
};
/** CI 待ちを自動で続けている課題（待ち始めと、直近に動かした時刻）。あきらめた課題は手で動かすまで続けない */
const ciWatches = new Map<string, CiWatch>();

/**
 * ホームとチケットの 2 つの画面（detailRoot に出す）と、上の帯に置く道具（tools）。
 * 画面は、ホーム（会話と、いまの相談）かチケット（全チケットの一覧と、選んだ 1 件の面）。最後に見た方を覚える
 */
export function mountTickets(
  tools: HTMLElement,
  detailRoot: HTMLElement,
): void {
  // 一覧で選んだチケットは URL のハッシュに持つ（開き直しても同じチケットが選ばれている）
  let selected: string | undefined = ticketFromHash(location.hash);
  // 「PR を見る」画面を開いたまま閉じた場合の URL。一覧を読んでから、そのチケットがあれば開く
  let reviewAtStart = reviewFromHash(location.hash);
  let view: ViewId = selected ? 'tickets' : loadView();
  let renderedId: string | undefined;
  let pane: Pane | undefined;
  let failedPane: Ticket | undefined;
  const paneUpdates = createPaneUpdates((id) =>
    view === 'tickets' && selected === id && renderedId === id
      ? pane
      : undefined,
  );
  let tickets: Ticket[] = [];
  // 最初の読み込みが成功するまで、一覧は空。空の一覧から事実を言わないための印（読み込めなかったときは、最後に読めた一覧のまま）
  let ticketsLoaded = false;
  let budgetNote = '';
  const consultScroll = createConsultPositions();
  const detailReq = latestWins();
  const listReq = latestWins();
  // 開いた段階や全文など、開閉の記憶（描き直しても保つ）
  const openState: OpenState = new Map();
  // 読めた詳細。相談と右の面のどちらで読んでも入れ、次に選んだときに先に見せる
  const details = createTicketDetails(window.twin.getTicket);
  /** 自分で終わり、まだ一覧を読み直していない実行 */
  const ending = new Map<string, Phase>();
  const shownRuns = () => withEnding(runState, ending);
  // 判断待ちの相談の見出しとおすすめ、カードに出す中身。ホームと一覧に出す
  const loader = createConsultLoader({
    getTicket: details.load,
    tickets: () => tickets,
    runState: shownRuns,
    changed: () => drawList(),
    // 渡せなかった指摘があれば、この相談への返答の下書きに入れる
    loaded: (t, escalation) =>
      review.surface(
        t.id,
        ticketKey(t, escalation),
        parseEscalation(escalation.body).options,
        escalation.marker?.attrs.reason,
      ),
  });
  const { askOf, detailOf } = loader;
  const refreshPane = createPaneRefresh(loader.loadDetails);

  // 画面を開いているあいだだけ覚える、あとでとまとめから外したもの
  let queueMemory = EMPTY_MEMORY;
  // 答えを渡した相談の鍵。一覧を読み直すまでの間、答えたばかりの相談を、また出さない
  const answeredKeys = new Set<string>();
  /** 相談のコメントを読めたチケットの、いまの相談の id（答えた相談と突き合わせる。読めていなければ undefined） */
  const escalationIdOf = (t: Ticket): number | undefined =>
    detailOf(t)?.escalation.id;
  const answeredAlready = (t: Ticket): boolean => {
    const d = loader.lastDetailOf(t);
    return Boolean(d && answeredKeys.has(ticketKey(t, d.escalation)));
  };
  const ticketsOf = (key: string): Ticket[] =>
    key
      .split(' ')
      .flatMap((k) => tickets.filter((t) => t.id === k.split('@')[0]));
  // ホームに出す相談の列。文を渡す途中のあいだは、その相談を先頭に固定する（読み直しで入れ替わらないように）
  const homeQueue = () => {
    const phase = flow.state().phase;
    if (!ticketsLoaded) return [];
    const queue = loader.homeQueue(queueMemory, answeredAlready);
    if (!queue) return undefined;
    return pinFirst(
      queue,
      phase.kind === 'idle' ? undefined : phase.key,
      (c) => replyTarget(c, consultDeps)?.key,
    );
  };
  // 文で答えた相談が、打った場所で見えているか（場所ごと。同じ相談がほかの場所に出ていても、そちらでは渡さない）
  const isShown = (key: string, place: Place): boolean =>
    isShownAt(
      {
        // 設定の画面を開いているあいだは、下の画面は隠れている
        covered: () => Boolean(detailRoot.hidden),
        reviewOpen: () => review.isOpen(),
        reviewShows: (k) => review.isShown(k),
        view: () => view,
        homeKey: () => {
          const first = homeQueue()?.[0];
          return !isApplying() && first
            ? replyTarget(first, consultDeps)?.key
            : undefined;
        },
        paneKey: () =>
          renderedId === selected ? pane?.consult?.targetKey : undefined,
        inputVisible: (p) =>
          onScreen(p === 'home' ? home.input : pane?.consult?.foot),
      },
      key,
      place,
    );
  const flow: ReplyFlow = createReplyFlow(window.twin, {
    isShown,
    later: (target) => {
      queueMemory = deferConsultation(queueMemory, {
        tickets: ticketsOf(target.key),
      });
      drawList();
    },
    reload: (target) => {
      // 一覧の更新日時が同じあいだは読み直さないので、読み直す相談の記憶を先に捨てる
      for (const t of ticketsOf(target.key)) loader.forget(t);
      void renderList(true);
      if (view === 'tickets') void renderPane();
    },
    answered: (target, text) => {
      // 答えた相談は、このあと一覧から外れる。指摘を渡せる選択肢が分かるうちに、渡した文に入っていた指摘を片付ける
      for (const t of ticketsOf(target.key))
        review.answered(t.id, target.key, text);
      for (const k of target.key.split(' ')) answeredKeys.add(k);
      // 投稿後の一覧は onRunState が読む。答えた相談は取得を待たずに外す。
      drawList();
      if (view === 'tickets') void renderPane();
    },
  });
  const actions = createTicketActions({
    tidied: clearFailure,
    redrawList: () => (view === 'home' ? renderHome() : drawRows()),
    paneOf: (id) => (renderedId === id ? pane : undefined),
    closed: (ticket, reason) => {
      tickets = afterClose(tickets, ticket, reason);
      drawList();
    },
    refresh: async (id) => {
      await Promise.all([
        renderList(true),
        view === 'tickets' && selected === id ? renderPane() : undefined,
      ]);
    },
    setKind: (id, kind) => window.twin.setTicketKind(id, kind),
  });
  const consultDeps: ConsultDeps = {
    unchecked: new Map(),
    actions,
    detailOf,
    headlineOf: (t) => askOf(t)?.headline || undefined,
    reasonOf: (t) =>
      detailOf(t)?.escalation.marker?.attrs.reason ?? askOf(t)?.reason,
    open: (id) => openTicket(id),
    leaveOut: (ts) => {
      queueMemory = separateTickets(queueMemory, ts);
    },
    // 答えが終わったとき、一覧で別のチケットを開いていれば、その面の相談も描き直す（押せなくしたボタンを戻す）
    redraw: () => {
      if (view === 'home') renderHome();
      else pane?.consult?.redraw();
    },
    answered: (key) => answeredKeys.add(key),
    reread: (t) => window.twin.getTicket(t.id),
    errorOf: loader.errorOf,
    accept: (detail) => {
      const { id } = detail.ticket;
      details.put(detail);
      loader.accept(detail);
      if (view === 'tickets' && selected === id && renderedId === id)
        showPane(id, detail);
    },
    refresh: async (tidied) => {
      await renderList(true);
      if (view === 'tickets' && selected && tidied?.has(selected))
        await renderPane();
    },
    flow,
    openReview: (visible) => void openReview(visible.ticket.id, visible),
  };
  const conversation: ConversationDeps = {
    flow,
    tickets: () => tickets,
    open: (id) => openTicket(id),
    redraw: () => {
      if (view === 'home') renderHome();
      else pane?.consult?.redraw();
    },
  };

  // 分身がもう動いた課題か（「始める」と「続きを進める」の出し分けと、空の案内に使う）
  let started = false;

  // ---- 画面の切り替え ----
  const syncHash = () => {
    const hash =
      view === 'tickets' ? ticketHash(selected, review.isOpen()) : '';
    // 戻る操作の履歴は増やさない（選び直すたびに戻る先が増えても、アプリの中で戻る意味が無い）
    if (location.hash === hash) return;
    try {
      history.replaceState(
        null,
        '',
        hash || location.pathname + location.search,
      );
    } catch {
      // URL を書き換えられない環境でも、選んだチケットはこのまま画面に出る（開き直したときに戻らないだけ）
    }
  };
  const showView = () => {
    // 設定から同じ面に戻るときは、裏で読んでいる詳細をそのまま使う。選びが変われば renderPane が前の読み取りを無効にする。
    if (view === 'home') {
      detailReq.cancel();
      review.close();
    }
    syncHash();
    window.dispatchEvent(new CustomEvent('twin:view', { detail: { view } }));
    if (view === 'home') renderHome();
    else renderTickets();
    flow.recheck();
  };
  const go = (next: ViewId) => {
    // 画面を移るので、打った場所で数えていた返答は、その場で取り消す（移った先へ引き継がない）
    if (next !== view) flow.leave();
    view = next;
    saveView(next);
    showView();
  };
  /** 一覧で 1 件を選ぶ（選び直すと切り替わり、undefined で選びを外す） */
  const select = (id: string | undefined) => {
    // 別のチケットに移る（開きかけの「PR を見る」も含めて）。数えていた返答は取り消し、開きかけは開かない
    if (id !== selected) {
      flow.leave();
      review.close();
    }
    selected = id;
    syncHash();
    listRoot.classList.toggle('has-sel', Boolean(id));
    drawRows();
    void renderPane();
    // 別のチケットの面になったら、数えている返答は、見えない所で渡さない
    flow.recheck();
  };
  /** どの画面からでも、チケットを開く。ホームの行、「分身に聞く」の #番号、新しい課題を作ったあと */
  const openTicket = (id: string) => {
    review.close();
    selected = id;
    go('tickets');
  };
  /** 「PR を見る」画面を開く。ホームの相談からでも、そのチケットの面に移ってから開く */
  const openReview = async (id: string, visible: ReviewPreview) => {
    const opener = view === 'tickets' ? focusedInPane() : undefined;
    if (view !== 'tickets' || selected !== id) {
      review.close();
      selected = id;
      go('tickets');
    }
    await review.open(id, visible, () => {
      restoreFocus(paneBox, opener);
      if (!focusedInPane()) focusPane();
    });
  };
  window.addEventListener('twin:go-home', () => go('home'));
  // 手順の画面の「ホームで頼む」。ホームを開き、頼みごとの例を入力欄に置く（送るのは本人）
  window.addEventListener('twin:ask-home', (e) => {
    go('home');
    home.prefill((e as CustomEvent<{ text: string }>).detail.text);
  });
  window.addEventListener('twin:go-tickets', (e) => {
    // 帯の「チケット」を押したら（設定の画面から戻るときは除く）、「PR を見る」を閉じてチケットの面に戻る。選びは外さない
    const reset = (e as CustomEvent<{ reset?: boolean }>).detail?.reset;
    const reviewing = review.isOpen();
    if (reset) {
      review.close();
      listView.filterOwner(false);
    }
    // チケットにいるときにもう一度押すと、選びを外す（狭い窓で一覧に戻る道）
    if (reset && !reviewing && view === 'tickets') selected = undefined;
    go('tickets');
  });

  // ---- 上の帯の道具 ----
  const listStatus = el('span', { class: 'muted' });
  const newTask = newTaskForm({
    place: () =>
      JSON.stringify([view, selected, detailRoot.hidden, review.isOpen()]),
    replying: () => flow.state().phase.kind !== 'idle',
    refresh: () => renderList(),
    start: (id) => resumeRun(id),
    open: (id) => openTicket(id),
  });

  // 読み直しが飛んでいる数。自動の読み直しは、飛んでいるあいだは重ねない
  let listLoading = 0;
  const refreshButton = el(
    'button',
    {
      type: 'button',
      class: 'link tool-link',
      onclick: () => void renderList(false, true),
    },
    'GitHub から読み直す',
  );
  let stoppedMessage = '';
  const renderList = async (background = false, manual = false) => {
    listLoading++;
    try {
      await loadList(background, manual);
    } finally {
      listLoading--;
    }
  };
  /** 一覧から無くなったチケットの選びを外す */
  const dropSelection = () => {
    selected = undefined;
    review.close();
    reviewAtStart = false;
    syncHash();
    listRoot.classList.remove('has-sel');
    if (view === 'tickets') void renderPane();
  };
  const loadList = async (background: boolean, manual: boolean) => {
    const seq = listReq.begin();
    const priorPane = pane;
    const overview = window.twin
      .overview('cached')
      .catch((error: unknown) => ({ error }));
    const list = window.twin.listTickets().then(
      (items) => ({ items }),
      (error: unknown) => ({ error }),
    );
    const o = await overview;
    if (!listReq.isLatest(seq)) return;
    if ('error' in o) {
      const error = errorText(o.error);
      listStatus.textContent = error === CORE_STOPPED ? CORE_STOPPED : '';
      window.dispatchEvent(
        new CustomEvent('twin:overview', { detail: { error } }),
      );
      ending.clear();
      if (ticketsLoaded) drawList();
      return;
    }
    window.dispatchEvent(new CustomEvent('twin:overview', { detail: o }));
    if (o.viewerPending) {
      // 本人の確認が遅くても一覧を先に出す。あとから届くのは準備の案内とサイドバーだけ。
      void window.twin.overview().then(
        (detail) => {
          if (listReq.isLatest(seq))
            window.dispatchEvent(new CustomEvent('twin:overview', { detail }));
        },
        (error: unknown) => {
          if (!listReq.isLatest(seq)) return;
          console.error('本人の確認に失敗しました', error);
          window.dispatchEvent(
            new CustomEvent('twin:overview', {
              detail: { error: errorText(error) },
            }),
          );
        },
      );
    }
    const { repos, autonomy } = o.config;
    if (seq === 1 && view === 'home') {
      const ids = loadConsultIds(repos);
      // 一覧の gh を先に起動し、応答待ちの間に詳細を読む。
      if (ids.length)
        setTimeout(() => {
          if (
            listReq.isLatest(seq) &&
            !ticketsLoaded &&
            view === 'home' &&
            !detailRoot.hidden
          )
            loader.preload(ids, details.warmFirst);
        }, 100);
    }
    newTask.setRepos(repos);
    newTask.setAutonomy(autonomy);
    budgetNote = budgetMessage(o);
    if (!repos.length) {
      tickets = [];
      ending.clear();
      details.retain(tickets);
      consultScroll.retain(tickets);
      ticketsLoaded = true;
      if (selected) dropSelection();
      drawList();
      listStatus.textContent =
        '「手順と任せ方」で扱うリポジトリを追加してください';
      return;
    }
    if (!background) listStatus.textContent = '読み込み中…';
    try {
      // 種類の名前や数は定義が決める。一覧と同じときに読み直し、一覧を描く前に揃える
      const [result] = await Promise.all([list, loadDefinitions()]);
      if (!listReq.isLatest(seq)) return;
      if ('error' in result) throw result.error;
      const known = new Map(tickets.map((t) => [t.id, t.priority]));
      ending.clear();
      tickets = result.items.map((t) => withLatestPriority(t, known.get(t.id)));
      details.retain(tickets);
      consultScroll.retain(tickets);
      ticketsLoaded = true;
      // ハッシュに残っていたチケットが、もう一覧に無いなら、選びを外す
      if (!newTask.keepSelection(selected, tickets) && selected)
        dropSelection();
      drawList();
      // 一覧と面の両方に必要な詳細も、開いている面で一度だけ読む。
      const open =
        view === 'tickets' ? tickets.find((t) => t.id === selected) : undefined;
      if (
        open &&
        pane &&
        pane === priorPane &&
        !refreshPane.reading() &&
        canRefresh(open.id) &&
        shouldRefreshPane(open, pane.detail.ticket, failedPane, manual)
      )
        void renderPane(open);
      refreshPane.loadList();
      if (reviewAtStart && selected) {
        reviewAtStart = false;
        void review.open(selected);
      }
      refreshButton.title = `最後に読み直した時刻: ${new Date().toLocaleTimeString()}`;
      // 停止前に届いた一覧を、停止のあとに描き終えることがある。停止の案内は消さない
      listStatus.textContent =
        stoppedMessage ||
        (tickets.length ? '' : '分身に任せた Issue はまだありません');
    } catch (error) {
      if (!listReq.isLatest(seq)) return;
      // 一覧は古いままでも、終わった実行を「動いている」と出し続けない
      ending.clear();
      if (ticketsLoaded) drawList();
      listStatus.textContent =
        stoppedMessage || `読み込めませんでした: ${errorText(error)}`;
    }
  };

  let waitingShown = -1;
  const drawList = () => {
    // 上の帯の「ホーム」の横に出す、あなたの番のチケットの数（ホームの上の帯、一覧の「あなたの番」と同じ数え方）
    const waiting = countsOf(tickets, listContext()).owner;
    if (waiting !== waitingShown) {
      waitingShown = waiting;
      window.dispatchEvent(
        new CustomEvent('twin:waiting', { detail: { count: waiting } }),
      );
    }
    flow.recheck();
    review.refresh();
    if (view === 'home') renderHome();
    else drawRows();
  };

  clear(tools, listStatus, refreshButton, newTask.root);

  // ウィンドウに戻ってきたときと、見えているあいだの 60 秒ごとに、GitHub から読み直す
  const autoRefresh = () => {
    if (listLoading === 0 && document.visibilityState === 'visible')
      void renderList(true);
    continueCiWait();
  };
  // CI の結果待ちは、本人の返答待ちではなく、終われば進める。アプリを開いているあいだ、一定の間隔で続きを実行する
  const continueCiWait = () => {
    const { last } = runState;
    // 直近の実行が CI 待ちでなくなった課題の記録は捨てる（あとで CI 待ちになったとき、古い待ち始めから数えない）
    for (const id of ciWatches.keys())
      if (!autoWaitOf(last[id])) {
        ciWatches.delete(id);
      }
    for (const [ticket, status] of Object.entries(last)) {
      const watch = ciWatches.get(ticket);
      if (watch?.stopped) continue;
      const step = ciWaitStep({
        last: status,
        running: isActive(runState, ticket),
        watch,
      });
      if (step.watch) ciWatches.set(ticket, step.watch);
      else ciWatches.delete(ticket);
      if (step.action === 'give_up') {
        const failure = step.watch?.failure;
        if (failure) {
          const text = `自動再開を止めました（${failure.reason}）。直したらチケットから再開してください`;
          runErrors.set(ticket, text);
          updateFailure(ticket, failure.reason, text, consultDeps.redraw);
        }
        drawList();
        refreshRunRow();
      } else if (step.action === 'run') {
        void attemptCiStart(
          ciWatches,
          ticket,
          () => window.twin.runTicket(ticket),
          (reason) => showRunError(ticket, reason),
        );
      }
    }
  };
  window.addEventListener('focus', autoRefresh);
  setInterval(autoRefresh, AUTO_REFRESH_MS);

  /** CI の結果待ちで止まっている課題（あきらめたものは除く） */
  const autoWaitingIds = (): Map<string, AutoWait> =>
    new Map(
      Object.entries(runState.last).flatMap(([id, s]) => {
        const wait = autoWaitOf(s);
        return wait && !ciWatches.get(id)?.stopped ? [[id, wait] as const] : [];
      }),
    );

  const listContext = (): ListContext => ({
    runState: shownRuns(),
    askOf,
    closedPrOf: (t) => {
      const d = detailOf(t);
      return closedPrOf(
        d?.escalation.marker?.attrs.reason ?? askOf(t)?.reason,
        d,
      )?.number;
    },
    autoWaiting: autoWaitingIds(),
    escalationIdOf,
    answeredNow: answeredAlready,
    now: Date.now(),
    kinds: currentKinds(),
  });

  // 始める・止めるの失敗。記録の「その他」は畳まれていて見えないので、ボタンの横に出す
  const runErrors = new Map<string, string>();
  // 面を描き直さずに、他の課題の実行で変わる所（ボタンの無効と一言）だけ直す
  const runNoteText = (id: string, kind: Ticket['kind']) => {
    if (actions.pendingKind(id)) return '種類を変えています…';
    const failed = runErrors.get(id);
    if (failed) return failed;
    const phase = phaseOf(runState, id);
    if (phase === 'running') return '実行中…';
    if (phase === 'queued') return QUEUED_TEXT;
    if (ciWatches.get(id)?.stopped)
      return AUTO_WAIT_TEXT[autoWaitOf(runState.last[id]) ?? 'ci'].giveUp;
    const status = runState.last[id];
    return status
      ? runResultText(status, events.current(id), kind, currentKinds())
      : '';
  };
  const refreshRunRow = () => {
    if (!selected || !pane || selected !== renderedId) return;
    pane.redrawRunNote();
  };

  // ---- ホーム ----
  // 会話の外枠と入力欄は 1 度だけ作る（読み直しのたびに描き直すのは会話の中身だけ。入力の文字とスクロールの位置を保つ）
  const home = mountHome(flow, conversation);

  const renderHome = (change?: FlowChange) => {
    renderedId = undefined;
    pane = replacePane(pane);
    detailRoot.classList.remove('tickets-mode');
    detailRoot.classList.add('home-mode');
    listRoot.remove();
    home.root.inert = false;
    if (home.root.parentElement !== detailRoot) clear(detailRoot, home.root);
    const queue = homeQueue();
    if (ticketsLoaded && queue) {
      const first = queue[0]?.tickets[0];
      if (!first || detailOf(first)) saveConsultIds(queue);
    }
    home.render(
      {
        tickets,
        runState: shownRuns(),
        liveLine: events.liveLine,
        open: openTicket,
        stop: (id) => stopRun(id),
        // 答えは投稿済みなのに、実行が動いていないもの（本人が止めた、または失われた）
        answeredStopped: tickets.filter(
          (t) =>
            needsOwner(t, shownRuns()) && answeredFor(t, escalationIdOf(t)),
        ),
        stopped: stoppedRows(
          buildTicketList(tickets, listContext()),
          listContext(),
        )[0]?.ticket,
        resume: (id) => resumeRun(id),
        counts: countsOf(tickets, listContext()),
        briefing: ticketsLoaded
          ? briefingOf(tickets, listContext(), queue?.[0], budgetNote)
          : undefined,
        showOwnerTurn,
        queue,
        consult: consultDeps,
        defer: (c) => {
          flow.leave();
          queueMemory = deferConsultation(queueMemory, c);
          drawList();
        },
      },
      change,
    );
  };
  flow.subscribe((change) => {
    if (change === 'tick') return;
    if (change === 'preview')
      return updateChatPreview(
        view === 'home' ? home.root : listRoot,
        flow.state().preview!,
      );
    if (view === 'home') renderHome(change);
    else if (pane?.consult) {
      pane.consult.redraw();
      if (change === 'sent' && !review.isOpen()) followBottom(pane.body);
    }
  });
  window.twin.chatHistory().then(
    (saved) => flow.loadHistory(saved),
    (e: unknown) =>
      flow.say(`これまでの会話を読めませんでした: ${errorText(e)}`),
  );

  // ---- チケット ----
  // 左の一覧と右の面は、別々に描き直す（一覧は一覧や実行が変わるたびに、右の面は選び直したときなどだけ）
  const listView = createTicketListView({
    warm: (t, row) =>
      details.warm(
        t,
        () =>
          document.visibilityState === 'visible' &&
          view === 'tickets' &&
          !review.isOpen() &&
          !detailRoot.hidden &&
          row.isConnected &&
          selected !== t.id,
      ),
    select: (id, keyboard) => {
      select(id);
      if (keyboard) focusPane();
    },
    start: (id) => resumeRun(id),
    stop: (id) => stopRun(id),
    actions,
    liveLine: events.liveLine,
  });
  const listBox = el('div', { class: 'tickets-list' }, listView.root);
  const paneBox = el('aside', {
    class: 'tickets-pane',
    'aria-label': '選んだチケット',
  });
  const focusPane = (target: HTMLElement = paneBox) => {
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
  };
  paneBox.addEventListener('pointerdown', () => {
    paneBox.removeAttribute('tabindex');
    pane?.body.removeAttribute('tabindex');
  });
  const scrollKeys = [
    'PageDown',
    'PageUp',
    ' ',
    'ArrowDown',
    'ArrowUp',
    'Home',
    'End',
  ];
  paneBox.addEventListener('keydown', (event) => {
    if (event.target === paneBox && pane && scrollKeys.includes(event.key))
      focusPane(pane.body);
  });
  const closePane = (keyboard: boolean) => {
    const id = selected;
    select(undefined);
    if (!keyboard) return;
    focusByKey(listBox, [`row:${id}`, 'filter:all'])?.scrollIntoView({
      block: 'nearest',
    });
  };
  const listRoot = el(
    'div',
    { class: 'tickets' },
    listBox,
    paneResizeHandle(),
    paneBox,
  );

  /** ホームの上の帯の「あなたの番」から。一覧を、あなたの番だけに絞って開く */
  const showOwnerTurn = () => {
    review.close();
    selected = undefined;
    listView.filterOwner(true);
    go('tickets');
  };

  const review = createReviewWiring({
    detailRoot,
    listRoot,
    tickets: () => tickets,
    selected: () => selected,
    waiting: (t) =>
      isWaiting(t, runState, escalationIdOf(t)) && !answeredAlready(t),
    detailOf,
    consult: consultDeps,
    flow,
    conversation,
    changed: () => {
      syncHash();
      flow.recheck();
    },
    // 相談の面（本文の先頭に置いている相談の頭）へ戻る
    toConsult: () => {
      if (!pane?.consult || !renderedId) return;
      const position = chatScroll(pane.body);
      position.following = false;
      position.top = 0;
      paneUpdates.restore(renderedId, pane, pane, false, position);
    },
  });

  const applyPriority = (id: string, priority: TicketPriority) => {
    tickets = withPriority(tickets, id, priority);
    drawList();
  };
  const drawRows = () => {
    listView.render({
      groups: buildTicketList(tickets, listContext()),
      selected,
    });
  };

  const renderTickets = () => {
    // 「PR を見る」を開いているあいだは、その画面が全面を持つ（下に残した一覧は、そのまま）
    if (review.isOpen()) return;
    detailRoot.classList.remove('home-mode');
    detailRoot.classList.add('tickets-mode');
    listRoot.classList.toggle('has-sel', Boolean(selected));
    // 設定の画面から戻ったときは、描いてある面がそのまま残っている。選びが同じなら作り直さない
    // （書きかけの返答と、スクロールの位置を壊さない）
    const shown = listRoot.parentElement === detailRoot;
    if (!shown) {
      renderedId = undefined;
      pane = replacePane(pane);
      if (detailRoot.contains(home.root)) home.root.inert = true;
      detailRoot.append(listRoot);
    }
    drawRows();
    if (selected !== renderedId || !selected) void renderPane();
  };

  /** 何も選んでいないときの右の面 */
  const renderIdle = () => {
    pane = replacePane(pane);
    renderedId = undefined;
    clear(
      paneBox,
      el(
        'p',
        { class: 'muted pane-loading' },
        'チケットを選ぶと、ここに詳細が出ます',
      ),
    );
  };

  /** チケットの詳細を読む。アプリを起動し直すと画面の記録は空になるので、無いときだけ、保存したログから読み戻す */
  const loadDetail = async (
    id: string,
    preview?: DetailPreview,
  ): Promise<TicketDetail> => {
    const restored = events.get(id)
      ? undefined
      : window.twin.runLog(id).catch(() => [] as RunEvent[]);
    const detail = await details.load(id, undefined, preview);
    if (restored) events.restore(id, await restored);
    return detail;
  };

  const buildPane = (id: string, detail: TicketDetail): Pane => {
    const t = detail.ticket;
    started = t.stage !== 'problem' || detail.comments.some((c) => c.byTwin);
    // いまの相談の種類は、開いたチケットのコメントから分かる（一覧の見出しを待たない）
    const reason = currentEscalation(detail.comments)?.marker?.attrs.reason;
    // 渡せなかった指摘があれば、この相談の返答の下書きに入れる（欄を作る前に）
    const escalation = currentEscalation(detail.comments);
    if (escalation)
      review.surface(
        id,
        ticketKey(t, escalation),
        parseEscalation(escalation.body).options,
        reason,
      );
    const state = rowStateOf(t, {
      runState,
      // 開いたチケットは、いま読んだコメントから、いまの相談の id が分かる
      escalationIdOf: (x) => (x.id === id ? escalation?.id : escalationIdOf(x)),
      answeredNow: answeredAlready,
    });
    return ticketPane({
      detail,
      state,
      events: () => events.get(id) ?? [],
      failed: () => runFailed(runState, id, runErrors.has(id)),
      started,
      phase: phaseOf(runState, id),
      runNote: () => runNoteText(id, t.kind),
      autoWait: autoWaitingIds().get(id),
      openState,
      answered: (key) => answeredKeys.has(key),
      previousConsult:
        renderedId === id && pane?.consult ? pane.consult : undefined,
      consult: consultDeps,
      conversation,
      close: closePane,
      start: () => resumeRun(id),
      stop: () => stopRun(id),
      openReview: () => void openReview(id, detail),
      prioritySaved: applyPriority,
    });
  };

  const refreshError = el('p', { class: 'muted pane-loading', role: 'alert' });
  const canRefresh = (id: string) =>
    document.visibilityState === 'visible' &&
    !detailRoot.hidden &&
    !review.isOpen() &&
    flow.canRefreshPane() &&
    !isApplying() &&
    !actions.pendingKind(id) &&
    !actions.pendingTidy(id) &&
    !pane?.root.querySelector('.prio-toggle:disabled');
  const renderPane = async (refresh?: Ticket) => {
    const id = selected;
    if (!id) {
      detailReq.cancel();
      return renderIdle();
    }
    if (
      pane &&
      renderedId === id &&
      refreshPane.deferHidden(id, document.visibilityState === 'visible')
    )
      return;
    await refreshPane.read(id, () => readPane(id, refresh));
  };

  const focusedInPane = () =>
    paneBox.contains(document.activeElement)
      ? (document.activeElement as HTMLElement)
      : undefined;
  const readPane = async (id: string, refresh?: Ticket) => {
    const seq = detailReq.begin();
    const ticket = refresh ?? tickets.find((t) => t.id === id);
    const first = renderedId !== id ? ticket : undefined;
    let cached = first ? details.get(first) : undefined;
    const restoring = !events.get(id);
    let loading: HTMLElement | undefined;
    if (cached) showPane(id, cached);
    else if (renderedId !== id) {
      pane = replacePane(pane);
      renderedId = undefined;
      loading = el('p', { class: 'muted pane-loading' }, '読み込み中…');
      const active = focusedInPane();
      clear(
        paneBox,
        ticket &&
          paneHead(
            ticket,
            rowStateOf(ticket, { ...listContext(), runState }),
            closePane,
          ),
        loading,
      );
      restoreFocus(paneBox, active);
    }
    let detail: TicketDetail;
    try {
      detail = await loadDetail(
        id,
        first && !cached
          ? {
              current: () =>
                detailReq.isLatest(seq) &&
                view === 'tickets' &&
                selected === id &&
                !pane
                  ? tickets.find((t) => t.id === id)
                  : undefined,
              show: (early) => {
                cached = early;
                showPane(id, early);
              },
            }
          : undefined,
      );
    } catch (error) {
      if (!detailReq.isLatest(seq) || (refresh && !canRefresh(id))) return;
      if (pane) {
        failedPane = ticket;
        refreshError.textContent = `最新の情報を読めませんでした: ${errorText(error)}`;
        paneBox.prepend(refreshError);
      } else if (loading) loading.textContent = errorText(error);
      return;
    }
    if (
      !detailReq.isLatest(seq) ||
      view !== 'tickets' ||
      (refresh && !canRefresh(id))
    )
      return;
    refreshError.remove();
    failedPane = undefined;
    if (detail.ticket.needsHuman || ticket?.needsHuman) {
      loader.accept(detail);
      drawList();
    }
    if (refresh && pane) cached = pane.detail;
    const priority = tickets.find((t) => t.id === id)?.priority;
    detail = { ...detail, ticket: withLatestPriority(detail.ticket, priority) };
    // 実行停止時の取得に失敗した面では、同じ Issue でも中止ボタンを相談に戻す。
    if (
      cached &&
      pane?.phase === phaseOf(runState, id) &&
      sameDetail(cached, detail)
    ) {
      if (restoring && events.get(id)?.length) {
        paneUpdates.redraw(id);
        refreshRunRow();
      }
      return;
    }
    showPane(id, detail);
  };

  paneBox.addEventListener('compositionstart', (event) =>
    refreshPane.compositionStart(event.target as Node),
  );
  paneBox.addEventListener('compositionend', refreshPane.compositionEnd);
  const showPane = (id: string, detail: TicketDetail) => {
    const current = pane;
    refreshPane.show(() => {
      if (current !== pane || selected !== id || view !== 'tickets') return;
      drawPane(id, detail);
    });
  };
  const drawPane = (id: string, detail: TicketDetail) => {
    // 開いたばかりか、描き直しか。描き直しでは、見ていた位置と、触っていたものを保つ
    const reopened = renderedId !== id;
    const active = focusedInPane();
    const reading = active !== undefined && active === pane?.body;
    const next = buildPane(id, detail);
    const { body, consult } = next;
    const position =
      consult &&
      chatScroll(body, consultScroll.forConsult(id, consult.targetKey));
    paneUpdates.restore(id, pane, next, reopened, position);
    pane = replacePane(pane, next);
    clear(paneBox, next.root);
    renderedId = id;
    failedPane = undefined;
    if (reading) focusPane(body);
    else restoreFocus(paneBox, active);
    flow.recheck();
  };

  const forgetRunError = (id: string) => {
    runErrors.delete(id);
    clearFailure(id);
  };

  /** 実行を始める。前の記録は画面から外し、これからの記録だけを出す */
  const startRun = (id: string) => {
    ciWatches.delete(id);
    forgetRunError(id);
    // 動いている・順番待ちなら core が断る。断られる前に、いま見ている記録を消さない
    if (!isActive(runState, id)) events.clear(id);
    return window.twin.runTicket(id);
  };

  /** 始める、止めるの失敗を、実行の記録と「始める」の横に出す（記録の「その他」は畳まれて見えない。握りつぶさない） */
  const showRunError = (id: string, e: unknown) => {
    const text = errorText(e);
    runErrors.set(id, text);
    addEvent({
      ticket: id,
      kind: 'error',
      local: true,
      text,
      at: new Date().toISOString(),
    });
    refreshRunRow();
    // ホームには、そのチケットの記録が見えない。答えの結果と同じ欄に出す。ほかの画面で起きても、戻ったときに見えるように持つ
    reportFailure(id, `${id}: ${text}`, () => {
      if (view === 'home') consultDeps.redraw();
    });
  };
  const stopRun = (id: string) =>
    void window.twin.stopRun(id).catch((e: unknown) => showRunError(id, e));
  const resumeRun = (id: string) =>
    void startRun(id).catch((e: unknown) => showRunError(id, e));

  const addEvent = (e: RecordEvent) => {
    events.append(e);
    if (view === 'tickets' && selected === e.ticket)
      paneUpdates.redraw(e.ticket);
    // 行の「いま何をしているか」は、描き直さず文だけ差し替える（畳んだ記録の開閉を保つ）
    if (isRunning(runState, e.ticket))
      for (const n of detailRoot.querySelectorAll<HTMLElement>('.live-line'))
        if (n.dataset.ticket === e.ticket)
          n.textContent = events.liveLine(e.ticket);
    // ステージが変わったら Issue を読み直す
    if (
      view === 'tickets' &&
      selected === e.ticket &&
      (e.kind === 'stage' || e.kind === 'escalated') &&
      /進めています|戻ります|広げます|本人に確認/.test(e.text)
    )
      void renderPane();
  };

  window.twin.onCoreStopped((message) => {
    stoppedMessage = message;
    const { active, last } = runState;
    const results = { ...last };
    for (const { ticket } of active) {
      results[ticket] = 'failed';
      runErrors.set(ticket, message);
    }
    updateRunState({ active: [], last: results });
    ending.clear();
    drawList();
    listStatus.textContent = message;
    if (pane && selected && renderedId === selected && pane.phase)
      showPane(selected, pane.detail);
    // 詳細が届く前の頭にも、段階の線に実行の印が出ている
    else if (view === 'tickets' && selected && !pane) void renderPane();
  });
  window.twin.onRunEvent(addEvent);
  // 実行の開始・終了で、Issue のラベル（要判断）と一覧の並びが変わるので、どちらも読み直す
  window.twin.onRunState((s) => {
    const prev = runState;
    updateRunState(s);
    for (const { ticket, phase } of prev.active)
      if (s.last[ticket] !== 'canceled') ending.set(ticket, phase);
    for (const id of ending.keys())
      if (isActive(s, id) || s.last[id] === 'canceled') ending.delete(id);
    // 始める経路は startRun だけではない。新たに動き始めた課題の前の失敗は、描き直す前に消す
    for (const id of startedBetween(prev, s)) forgetRunError(id);
    // 動いていた課題が止まった。分身が直して push したなら、「PR を見る」の差分を新しい版に読み直す
    for (const id of stoppedBetween(prev, s)) review.ran(id);
    // 動き終わりが CI 待ちなら、ここから 2 分あけて続ける（待ち始めは、最初に見たときから数える）
    continueCiWait();
    // 始まったことと、本人が止めたことは、一覧の読み直しを待たずに出す
    drawList();
    void renderList(true);
    // 選んでいる課題は、実行中にならずに再開に失敗した場合も描き直す。他の課題の実行で書きかけの返答を消さない
    refreshRunRow();
    if (view === 'tickets' && shouldRedrawDetail(selected, prev, s))
      void renderPane();
  });
  window.addEventListener('twin:config', () => void renderList());
  // 設定の画面を開いたとき、ウィンドウが見えなくなったときも、数えている返答は、見えない所で渡さない
  window.addEventListener('twin:settings', () => flow.recheck());
  document.addEventListener('visibilitychange', () => {
    flow.recheck();
    if (document.visibilityState !== 'visible') return;
    if (refreshPane.resume(selected) && view === 'tickets') void renderPane();
  });

  void window.twin
    .runState()
    .then((s) => {
      updateRunState(s);
      drawList();
    })
    .catch((error: unknown) => {
      listStatus.textContent = errorText(error);
    });
  showView();
  void renderList();
}
