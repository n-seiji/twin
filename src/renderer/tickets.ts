import type {
  RunEvent,
  RunState,
  Ticket,
  TicketAsk,
  TicketDetail,
} from '../shared/types';
import { mountHome } from './home-view';
import { headlineDue, isWaiting } from './home';
import { createReplyFlow, type FlowChange, type ReplyFlow } from './reply-flow';
import type { ConversationDeps } from './conversation-view';
import {
  isApplying,
  replyTarget,
  ticketKey,
  type ConsultDeps,
} from './consult-view';
import {
  EMPTY_MEMORY,
  buildQueue,
  deferConsultation,
  pinFirst,
  separateTickets,
  type QueueEntry,
} from './consultation-queue';
import type { ConsultDetail } from './consultation-send';
import { waitForRun, type ApplyDeps } from './bundle-apply';
import { askGroupOf } from '../shared/ask-group';
import { currentEscalation, parseEscalation } from './escalation-view';
import { clear, el, errorText, type OpenState } from './dom';
import { permitSignature } from '../shared/permit';
import {
  CI_GIVE_UP_TEXT,
  CI_WAIT_TEXT,
  ciWaitStep,
  type CiWatch,
} from './ci-wait';
import { latestWins, shouldRedrawDetail } from './latest';
import { newTaskForm } from './new-task-form';
import { buildDiagram, rowFor, type DiagramContext } from './diagram';
import { diagramMap, idlePane } from './diagram-view';
import { paneResizeHandle } from './pane-resize';
import { ticketPane, type Pane } from './ticket-pane';
import { createReviewHost } from './review-host';
import { fixOption } from './review-send';
import type { ReviewConsult } from './review-view';
import { liveLine } from './run-view';
import {
  VIEW_KEY,
  normalizeView,
  reviewFromHash,
  ticketFromHash,
  ticketHash,
  type ViewId,
} from './view-state';

function loadView(): ViewId {
  try {
    return normalizeView(localStorage.getItem(VIEW_KEY));
  } catch {
    return 'home';
  }
}
function saveView(v: ViewId): void {
  try {
    localStorage.setItem(VIEW_KEY, v);
  } catch {
    // 覚えられなくても、画面は動く
  }
}

/** チケットの一覧と、ホーム・ダイヤの画面（仕様書 15 章）。データは GitHub Issue からだけ得る */

const STATUS_TEXT: Record<string, string> = {
  done: '完了しました',
  escalated: '本人の判断待ちで止まりました',
  waiting: '本人の返答待ちです',
  waiting_ci: CI_WAIT_TEXT,
  failed: '失敗しました',
  budget: '予算の上限で止まりました',
  canceled: '中止しました',
  paused: '一区切りで止まりました。もう一度実行すると続きから進めます',
};

const AUTO_REFRESH_MS = 60_000;
const DETAIL_RETRY_MS = 5 * 60_000;
/** 何も選んでいないときの右の面に出す、最近動いたチケットの数 */
const RECENT_MAX = 6;
const events = new Map<string, RunEvent[]>();
let runState: RunState = {};
/** 実行中のチケットを画面が見始めた時刻（ISO）。アプリを開く前から動いていたものは、見始めた時刻になる */
const runningSince = new Map<string, string>();
const noteRunning = (s: RunState): void => {
  for (const id of runningSince.keys())
    if (id !== s.running) runningSince.delete(id);
  if (s.running && !runningSince.has(s.running))
    runningSince.set(s.running, new Date().toISOString());
};
/** CI 待ちを自動で続けている課題（待ち始めと、直近に動かした時刻）。あきらめた課題は ciGaveUp に入れ、手で動かすまで続けない */
const ciWatches = new Map<string, CiWatch>();
const ciGaveUp = new Set<string>();

/** 面を描き直したあと、触っていたものにフォーカスを戻す（使い回した欄はそのもの、作り直した見出しは同じキーのもの） */
function restoreFocus(root: HTMLElement, active: HTMLElement | undefined) {
  if (!active) return;
  const key = active.dataset.key;
  const target = active.isConnected
    ? active
    : key
      ? root.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)
      : null;
  target?.focus({ preventScroll: true });
}

/**
 * ホームとダイヤの 2 つの画面（detailRoot に出す）と、上の帯に置く道具（tools）。
 * 画面は、ホーム（相談を 1 つずつ）かダイヤ（全チケットの路線図と、選んだ 1 件の面）。最後に見た方を覚える
 */
export function mountTickets(
  tools: HTMLElement,
  detailRoot: HTMLElement,
): void {
  // ダイヤで選んだチケットは URL のハッシュに持つ（開き直しても同じチケットが選ばれている）
  let selected: string | undefined = ticketFromHash(location.hash);
  // 「PR を見る」画面を開いたまま閉じた場合の URL。一覧を読んでから、そのチケットがあれば開く
  let reviewAtStart = reviewFromHash(location.hash);
  let view: ViewId = selected ? 'diagram' : loadView();
  let renderedId: string | undefined;
  let pane: Pane | undefined;
  let tickets: Ticket[] = [];
  const detailReq = latestWins();
  const listReq = latestWins();
  // 開いた駅や全文など、開閉の記憶（描き直しても保つ）
  const openState: OpenState = new Map();
  // 判断待ちの相談の見出しとおすすめ。ホームとダイヤに出す。詳細を読まないと分からないので、判断待ちのものだけ、一覧のあとで読む。
  // 課題ごとに、更新日時が同じあいだは読み直さない（更新日時が変われば別の相談として扱う）
  const asks = new Map<string, { updatedAt: string; ask: TicketAsk }>();
  const headlinesLoading = new Set<string>();
  const askOf = (t: Ticket): TicketAsk | undefined => {
    // 更新日時が変わって読み直しているあいだは、前の相談のまま組分けする（読み終わるまで行が別の組へ跳ばないように）
    return asks.get(t.id)?.ask;
  };
  // 読めなかった課題は、5 分は読みに行かない（読めない課題を、一覧を読み直すたびに試さない）
  const headlineFailures = new Map<string, number>();
  const loadHeadlines = () => {
    for (const t of tickets) {
      const key = `${t.id}@${t.updatedAt}`;
      if (
        headlinesLoading.has(key) ||
        !headlineDue(
          t,
          asks.get(t.id)?.updatedAt,
          headlineFailures.get(t.id),
          Date.now(),
        )
      )
        continue;
      headlinesLoading.add(key);
      void window.twin
        .ticketAsk(t.id)
        .then(
          (ask) => {
            headlineFailures.delete(t.id);
            asks.set(t.id, { updatedAt: t.updatedAt, ask });
            drawList();
          },
          // 見出しが無くても、行は題だけで使える
          () => headlineFailures.set(t.id, Date.now()),
        )
        .finally(() => headlinesLoading.delete(key));
    }
  };

  // 相談のカードに出す中身（背景、選択肢、確認のコメント）。判断待ちのものだけ、見出しのあとに 1 件ずつ読む。
  // getTicket は PR や checks まで読むので、並べて呼ばず、更新日時が同じあいだは読み直さない
  const details = new Map<string, ConsultDetail & { updatedAt: string }>();
  const detailFailures = new Map<string, { at: number; message: string }>();
  const detailsLoading = new Set<string>();
  let detailChain: Promise<unknown> = Promise.resolve();
  const detailOf = (t: Ticket): ConsultDetail | undefined => {
    const d = details.get(t.id);
    return d?.updatedAt === t.updatedAt ? d : undefined;
  };
  const loadDetails = () => {
    for (const t of tickets) {
      const failed = detailFailures.get(t.id);
      if (
        !isWaiting(t, runState.running) ||
        detailOf(t) ||
        detailsLoading.has(t.id) ||
        (failed !== undefined && Date.now() - failed.at < DETAIL_RETRY_MS)
      )
        continue;
      detailsLoading.add(t.id);
      detailChain = detailChain.then(() =>
        window.twin
          .getTicket(t.id)
          .then((d) => {
            const escalation = currentEscalation(d.comments);
            if (!escalation) throw new Error('相談のコメントがありません');
            detailFailures.delete(t.id);
            // 渡せなかった指摘があれば、この相談への返答の下書きに入れる
            review.surface(
              t.id,
              ticketKey(t, escalation),
              parseEscalation(escalation.body).options,
              escalation.marker?.attrs.reason,
            );
            details.set(t.id, {
              updatedAt: t.updatedAt,
              escalation,
              parsed: parseEscalation(escalation.body),
              pullRequests: d.pullRequests,
              permit: d.permit,
              operations: d.operations,
              canOpenPullRequest: d.canOpenPullRequest,
            });
            drawList();
          })
          // 読めなくても、その相談は中身なしで 1 件ずつ出る（まとめない）。理由はカードに出し、ログにも残す
          .catch((e: unknown) => {
            console.error(`[twin] 相談の中身を読めませんでした: ${t.id}`, e);
            detailFailures.set(t.id, { at: Date.now(), message: errorText(e) });
            drawList();
          })
          .finally(() => detailsLoading.delete(t.id)),
      );
    }
  };

  // 画面を開いているあいだだけ覚える、あとでとまとめから外したもの
  let queueMemory = EMPTY_MEMORY;
  // 答えを渡した相談の鍵。一覧を読み直すまでの間、答えたばかりの相談を、また出さない
  const answeredKeys = new Set<string>();
  const answeredAlready = (t: Ticket): boolean => {
    const d = details.get(t.id);
    return Boolean(d && answeredKeys.has(ticketKey(t, d.escalation)));
  };
  const queueNow = () => {
    const entries: QueueEntry[] = tickets
      .filter((t) => isWaiting(t, runState.running) && !answeredAlready(t))
      .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt))
      .map((ticket) => {
        const d = detailOf(ticket);
        const reason =
          d?.escalation.marker?.attrs.reason ?? askOf(ticket)?.reason;
        return {
          ticket,
          ask: d
            ? {
                reason,
                options: d.parsed.options,
                // 許可の相談は、操作の全文と入力の印（コアの記録）が同じものだけを 1 つにまとめる
                blocked: d.permit
                  ? permitSignature(d.permit)
                  : d.parsed.blocked?.command,
              }
            : askOf(ticket)
              ? { reason }
              : undefined,
        };
      });
    return buildQueue(entries, queueMemory);
  };
  // 答えると続けて実行が始まり、同時に動かせるのは 1 つだけなので、終わるまで待ってから次を答える
  const applyDeps: ApplyDeps = {
    runningNow: async () => (await window.twin.runState()).running,
    waitRun: (id) =>
      waitForRun(id, {
        subscribe: (l) => window.twin.onRunState(l),
        read: () => window.twin.runState(),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        now: Date.now,
      }),
  };
  const ticketsOf = (key: string): Ticket[] =>
    key
      .split(' ')
      .flatMap((k) => tickets.filter((t) => t.id === k.split('@')[0]));
  // ホームに出す相談の列。文を渡す途中のあいだは、その相談を先頭に固定する（読み直しで入れ替わらないように）
  const homeQueue = () => {
    const phase = flow.state().phase;
    return pinFirst(
      queueNow(),
      phase.kind === 'idle' ? undefined : phase.key,
      (c) => replyTarget(c, consultDeps)?.key,
    );
  };
  // 文で答えた相談が、いま見えているか。ホームなら先頭の相談、ダイヤなら面の相談。見えていないあいだは、渡さない
  const isShown = (key: string): boolean => {
    // 設定の画面を開いているあいだは、下の画面は隠れている。相談も見えていない
    if (detailRoot.hidden) return false;
    if (review.isOpen()) return review.isShown(key);
    if (view === 'home') {
      const first = homeQueue()[0];
      return (
        !isApplying() &&
        Boolean(first) &&
        replyTarget(first!, consultDeps)?.key === key
      );
    }
    return renderedId === selected && pane?.consult?.targetKey === key;
  };
  const reloadAfter = () => {
    void renderList(true);
    if (view === 'diagram') void renderPane();
  };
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
      for (const t of ticketsOf(target.key)) {
        details.delete(t.id);
        detailFailures.delete(t.id);
      }
      reloadAfter();
    },
    answered: (target) => {
      for (const t of ticketsOf(target.key)) review.answered(t.id);
      for (const k of target.key.split(' ')) answeredKeys.add(k);
      reloadAfter();
    },
  });
  const consultDeps: ConsultDeps = {
    detailOf,
    headlineOf: (t) => askOf(t)?.headline || undefined,
    reasonOf: (t) =>
      detailOf(t)?.escalation.marker?.attrs.reason ?? askOf(t)?.reason,
    open: (id) => openTicket(id),
    leaveOut: (ts) => {
      queueMemory = separateTickets(queueMemory, ts);
    },
    redraw: () => {
      if (view === 'home') renderHome();
    },
    apply: applyDeps,
    reread: (t) => window.twin.getTicket(t.id),
    errorOf: (t) => detailFailures.get(t.id)?.message,
    refresh: () => void renderList(true),
    flow,
    openReview: (id) => void openReview(id),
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
      view === 'diagram' ? ticketHash(selected, review.isOpen()) : '';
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
    detailReq.cancel();
    if (view === 'home') review.close();
    syncHash();
    window.dispatchEvent(new CustomEvent('twin:view', { detail: { view } }));
    if (view === 'home') renderHome();
    else renderDiagram();
    flow.recheck();
  };
  const go = (next: ViewId) => {
    view = next;
    saveView(next);
    showView();
  };
  /** ダイヤで 1 件を選ぶ（選び直すと切り替わり、undefined で選びを外す） */
  const select = (id: string | undefined) => {
    selected = id;
    syncHash();
    diagramRoot.classList.toggle('has-sel', Boolean(id));
    drawMap();
    void renderPane();
    // 別のチケットの面になったら、数えている返答は、見えない所で渡さない
    flow.recheck();
  };
  /** どの画面からでも、チケットを開く。ホームの行、「分身に聞く」の #番号、新しい課題を作ったあと */
  const openTicket = (id: string) => {
    review.close();
    selected = id;
    go('diagram');
  };
  /** 「PR を見る」画面を開く。ホームの相談からでも、そのチケットのダイヤに移ってから開く */
  const openReview = async (id: string) => {
    if (view !== 'diagram' || selected !== id) {
      review.close();
      selected = id;
      go('diagram');
    }
    await review.open(id);
  };
  window.addEventListener('twin:go-home', () => go('home'));
  window.addEventListener('twin:go-diagram', (e) => {
    // 帯の「ダイヤ」を押したら（設定の画面から戻るときは除く）、「PR を見る」を閉じてチケットの面に戻る。選びは外さない
    const reset = (e as CustomEvent<{ reset?: boolean }>).detail?.reset;
    const reviewing = review.isOpen();
    if (reset) review.close();
    // ダイヤにいるときにもう一度押すと、選びを外す（狭い窓で一覧に戻る道）
    if (reset && !reviewing && view === 'diagram') selected = undefined;
    go('diagram');
  });

  // ---- 上の帯の道具 ----
  const listStatus = el('span', { class: 'muted' });
  const newTask = newTaskForm({
    refresh: () => renderList(),
    start: (id) => startRun(id),
    open: (id) => openTicket(id),
  });

  // 読み直しが飛んでいる数。自動の読み直しは、飛んでいるあいだは重ねない
  let listLoading = 0;
  const refreshButton = el(
    'button',
    {
      type: 'button',
      class: 'link tool-link',
      onclick: () => void renderList(),
    },
    'GitHub から読み直す',
  );
  const renderList = async (background = false) => {
    listLoading++;
    try {
      await loadList(background);
    } finally {
      listLoading--;
    }
  };
  const loadList = async (background: boolean) => {
    const seq = listReq.begin();
    const o = await window.twin.overview().catch(() => undefined);
    if (!listReq.isLatest(seq)) return;
    const repos = o?.config.repos ?? [];
    newTask.setRepos(repos);
    if (o) newTask.setAutonomy(o.config.autonomy);
    if (!repos.length) {
      tickets = [];
      drawList();
      listStatus.textContent =
        '「手順と任せ方」で扱うリポジトリを追加してください';
      return;
    }
    if (!background) listStatus.textContent = '読み込み中…';
    try {
      const fetched = await window.twin.listTickets();
      if (!listReq.isLatest(seq)) return;
      tickets = fetched;
      // ハッシュに残っていたチケットが、もう一覧に無いなら、選びを外す
      if (selected && !tickets.some((t) => t.id === selected)) {
        selected = undefined;
        review.close();
        reviewAtStart = false;
        syncHash();
        diagramRoot.classList.remove('has-sel');
        if (view === 'diagram') void renderPane();
      }
      drawList();
      loadHeadlines();
      loadDetails();
      if (reviewAtStart && selected) {
        reviewAtStart = false;
        void review.open(selected);
      }
      refreshButton.title = `最後に読み直した時刻: ${new Date().toLocaleTimeString()}`;
      listStatus.textContent = tickets.length
        ? ''
        : '分身に任せた Issue（twin ラベル付き）はまだありません';
    } catch (error) {
      if (!listReq.isLatest(seq)) return;
      listStatus.textContent = `読み込めませんでした: ${errorText(error)}`;
    }
  };

  let waitingShown = -1;
  const drawList = () => {
    // 上の帯の「ホーム」の横に出す、返事を待っている相談の数（まとめた相談は 1 つ）
    const waiting = queueNow().length;
    if (waiting !== waitingShown) {
      waitingShown = waiting;
      window.dispatchEvent(
        new CustomEvent('twin:waiting', { detail: { count: waiting } }),
      );
    }
    flow.recheck();
    review.refresh();
    if (view === 'home') renderHome();
    else {
      drawMap();
      if (!selected) renderIdle();
    }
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
    const last = runState.lastStatus;
    // 直近の実行が CI 待ちでなくなった課題の記録は捨てる（あとで CI 待ちになったとき、古い待ち始めから数えない）
    for (const id of [...ciWatches.keys(), ...ciGaveUp])
      if (id !== last?.ticket || last.status !== 'waiting_ci') {
        ciWatches.delete(id);
        ciGaveUp.delete(id);
      }
    const step = ciWaitStep({
      last,
      running: runState.running,
      watch: last ? ciWatches.get(last.ticket) : undefined,
      now: Date.now(),
    });
    if (!last) return;
    if (step.watch) ciWatches.set(last.ticket, step.watch);
    else ciWatches.delete(last.ticket);
    if (step.action === 'give_up' && !ciGaveUp.has(last.ticket)) {
      ciGaveUp.add(last.ticket);
      drawList();
      refreshRunRow();
    } else if (step.action === 'run') {
      // 記録は消さず、続きを足す
      void window.twin.runTicket(last.ticket).catch(() => undefined);
    }
  };
  window.addEventListener('focus', autoRefresh);
  setInterval(autoRefresh, AUTO_REFRESH_MS);

  /** CI の結果待ちで止まっている課題（あきらめたものは除く） */
  const ciWaitingId = () =>
    runState.lastStatus?.status === 'waiting_ci' &&
    !ciGaveUp.has(runState.lastStatus.ticket)
      ? runState.lastStatus.ticket
      : undefined;

  const liveLineOf = (id: string) => liveLine(events.get(id) ?? []);
  const diagramContext = (): DiagramContext => ({
    runningId: runState.running,
    askOf,
    ciWaitingId: ciWaitingId(),
    now: Date.now(),
  });

  // 面を描き直さずに、他の課題の実行で変わる所（ボタンの無効と一言）だけ直す
  const runNoteText = (id: string) => {
    if (runState.running === id) return '実行中…';
    if (runState.running) return `${runState.running} を実行中`;
    if (ciGaveUp.has(id)) return CI_GIVE_UP_TEXT;
    return runState.lastStatus?.ticket === id
      ? (STATUS_TEXT[runState.lastStatus.status] ?? '')
      : '';
  };
  const refreshRunRow = () => {
    if (!selected || !pane) return;
    if (pane.runButton) pane.runButton.disabled = Boolean(runState.running);
    pane.runNote.textContent = runNoteText(selected);
  };

  // ---- ホーム ----
  // 会話の外枠と入力欄は 1 度だけ作る（読み直しのたびに描き直すのは会話の中身だけ。入力の文字とスクロールの位置を保つ）
  const home = mountHome(flow, conversation);

  const renderHome = (change?: FlowChange) => {
    renderedId = undefined;
    pane = undefined;
    detailRoot.classList.remove('diagram-mode');
    detailRoot.classList.add('home-mode');
    if (home.root.parentElement !== detailRoot) clear(detailRoot, home.root);
    home.render(
      {
        tickets,
        runningId: runState.running,
        eventsOf: (id) => events.get(id) ?? [],
        open: openTicket,
        queue: homeQueue(),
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
    if (view === 'home') renderHome(change);
    else pane?.consult?.redraw();
  });
  window.twin.chatHistory().then(
    (saved) => flow.loadHistory(saved),
    (e: unknown) =>
      flow.say(`これまでの会話を読めませんでした: ${errorText(e)}`),
  );

  // ---- ダイヤ ----
  // 左の路線図と右の面は、別々に描き直す（路線図は一覧や実行が変わるたびに、右の面は選び直したときなどだけ）
  const mapBox = el('div', { class: 'diagram-map' });
  const paneBox = el('aside', {
    class: 'diagram-pane',
    'aria-label': '選んだチケット',
  });
  const diagramRoot = el(
    'div',
    { class: 'diagram' },
    mapBox,
    paneResizeHandle(),
    paneBox,
  );

  /** 「PR を見る」に渡す、いまの相談。指摘を渡せる選択肢が無ければ、optionNumber は無い */
  const reviewConsult = (t: Ticket): ReviewConsult | undefined => {
    const d = detailOf(t);
    if (!d || !isWaiting(t, runState.running) || answeredAlready(t))
      return undefined;
    const reason = consultDeps.reasonOf(t);
    const group = askGroupOf(reason);
    const target = replyTarget(
      { id: t.id, tickets: [t], group, why: '', deferred: false },
      consultDeps,
    );
    return target
      ? {
          target,
          optionNumber: fixOption(d.parsed.options, reason)?.number,
          isMerge: group === 'merge',
        }
      : undefined;
  };
  const review = createReviewHost({
    detailRoot,
    diagramRoot,
    tickets: () => tickets,
    consultFor: reviewConsult,
    flow,
    conversation,
    store: localStorage,
    changed: () => {
      syncHash();
      flow.recheck();
    },
    // 相談の面（チケットの面の、相談の頭）へ戻る
    toConsult: () =>
      requestAnimationFrame(() => {
        if (pane?.consult)
          pane.body.scrollTop = pane.consult.node.offsetTop - 8;
      }),
  });

  const drawMap = () => {
    clear(
      mapBox,
      diagramMap({
        diagram: buildDiagram(tickets, diagramContext()),
        selected,
        liveLine: liveLineOf,
        select,
      }),
    );
  };

  const renderDiagram = () => {
    // 「PR を見る」を開いているあいだは、その画面が全面を持つ（下に残したダイヤは、そのまま）
    if (review.isOpen()) return;
    detailRoot.classList.remove('home-mode');
    detailRoot.classList.add('diagram-mode');
    diagramRoot.classList.toggle('has-sel', Boolean(selected));
    // 設定の画面から戻ったときは、描いてある面がそのまま残っている。選びが同じなら作り直さない
    // （書きかけの返答と、スクロールの位置を壊さない）
    const shown = diagramRoot.parentElement === detailRoot;
    if (!shown) {
      renderedId = undefined;
      pane = undefined;
      clear(detailRoot, diagramRoot);
    }
    drawMap();
    if (selected !== renderedId || !selected) void renderPane();
  };

  /** 何も選んでいないときの右の面 */
  const renderIdle = () => {
    pane = undefined;
    renderedId = undefined;
    // 60 秒ごとの読み直しで、読んでいる位置を失わない
    const keep = paneBox.querySelector('.pane-idle')?.scrollTop ?? 0;
    const recent = buildDiagram(tickets, diagramContext())
      .groups.flatMap((g) => g.rows)
      .filter((r) => r.state !== 'running')
      .sort(
        (a, b) =>
          Date.parse(b.ticket.updatedAt) - Date.parse(a.ticket.updatedAt),
      )
      .slice(0, RECENT_MAX);
    clear(
      paneBox,
      idlePane({
        running: tickets.find((t) => t.id === runState.running),
        liveLine: liveLineOf,
        recent,
        open: select,
        stop: () => void window.twin.stopRun(),
      }),
    );
    const idle = paneBox.querySelector('.pane-idle');
    if (idle) idle.scrollTop = keep;
  };

  /** チケットの詳細を読む。アプリを起動し直すと画面の記録は空になるので、無いときだけ、保存したログから読み戻す */
  const loadDetail = async (id: string): Promise<TicketDetail> => {
    const restored = events.has(id)
      ? undefined
      : window.twin.runLog(id).catch(() => [] as RunEvent[]);
    const detail = await window.twin.getTicket(id);
    if (restored && !events.has(id)) events.set(id, await restored);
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
    const row = rowFor(t, {
      ...diagramContext(),
      askOf: (x) =>
        x.id === id && reason ? { headline: '', reason } : askOf(x),
    });
    return ticketPane({
      detail,
      row,
      events: () => events.get(id) ?? [],
      busy: Boolean(runState.running) && runState.running !== id,
      started,
      running: runState.running === id,
      runNote: runNoteText(id),
      ciWaiting: ciWaitingId() === id,
      openState,
      answered: (key) => answeredKeys.has(key),
      previousConsult:
        renderedId === id && pane?.consult ? pane.consult : undefined,
      consult: consultDeps,
      conversation,
      close: () => select(undefined),
      start: () =>
        void startRun(id).catch((e: unknown) =>
          addEvent({
            ticket: id,
            kind: 'error',
            text: errorText(e),
            at: new Date().toISOString(),
          }),
        ),
      stop: () => void window.twin.stopRun(),
      openReview: () => void openReview(id),
      // 種類が変わると、路線図の組も変わる
      refresh: () => {
        void renderList(true);
        void renderPane();
      },
    });
  };

  const renderPane = async () => {
    const id = selected;
    if (!id) {
      detailReq.cancel();
      return renderIdle();
    }
    const seq = detailReq.begin();
    // 同じチケットの描き直しでは、読み込み中の表示に差し替えない（画面が一瞬空になる）
    if (renderedId !== id)
      clear(paneBox, el('p', { class: 'muted pane-loading' }, '読み込み中…'));
    let detail: TicketDetail;
    try {
      detail = await loadDetail(id);
    } catch (error) {
      if (detailReq.isLatest(seq))
        clear(
          paneBox,
          el('p', { class: 'muted pane-loading' }, errorText(error)),
        );
      return;
    }
    if (!detailReq.isLatest(seq) || view !== 'diagram') return;
    // 開いたばかりか、描き直しか。描き直しでは、見ていた位置と、触っていたものを保つ
    const reopened = renderedId !== id;
    const keep =
      paneBox.querySelector<HTMLElement>('.pane-body')?.scrollTop ?? 0;
    const active = paneBox.contains(document.activeElement)
      ? (document.activeElement as HTMLElement)
      : undefined;
    const next = buildPane(id, detail);
    pane = next;
    clear(paneBox, next.root);
    renderedId = id;
    restoreFocus(paneBox, active);
    flow.recheck();
    const { body, consult } = next;
    // 開いたときは、相談があればその頭、無ければ記録の最後まで送る。Issue の本文を畳むかの測り直し（次のフレーム）のあとで合わせる
    requestAnimationFrame(() => {
      if (!reopened) body.scrollTop = keep;
      else if (consult) body.scrollTop = consult.node.offsetTop - 8;
      else body.scrollTop = body.scrollHeight;
    });
  };

  /** 実行を始める。前の記録は画面から外し、これからの記録だけを出す */
  const startRun = (id: string) => {
    ciWatches.delete(id);
    ciGaveUp.delete(id);
    events.set(id, []);
    return window.twin.runTicket(id);
  };

  const addEvent = (e: RunEvent) => {
    const list = events.get(e.ticket) ?? [];
    list.push(e);
    events.set(e.ticket, list.slice(-500));
    if (view === 'diagram' && selected === e.ticket && pane) {
      // 読み返している最中は一番下へ飛ばさない
      const body = pane.body;
      const atBottom =
        body.scrollHeight - body.scrollTop - body.clientHeight < 24;
      pane.redrawRecord();
      if (atBottom) body.scrollTop = body.scrollHeight;
    }
    // 行の「いま何をしているか」は、描き直さず文だけ差し替える（畳んだ記録の開閉を保つ）
    if (runState.running === e.ticket)
      for (const n of detailRoot.querySelectorAll<HTMLElement>('.live-line'))
        if (n.dataset.ticket === e.ticket) n.textContent = liveLine(list);
    // ステージが変わったら Issue を読み直す
    if (
      view === 'diagram' &&
      selected === e.ticket &&
      (e.kind === 'stage' || e.kind === 'escalated') &&
      /進めています|戻ります|広げます|本人に確認/.test(e.text)
    )
      void renderPane();
  };

  window.twin.onRunEvent(addEvent);
  // 実行の開始・終了で、Issue のラベル（要判断）と一覧の並びが変わるので、どちらも読み直す
  window.twin.onRunState((s) => {
    const prev = runState;
    runState = s;
    noteRunning(s);
    // 動いていた課題が止まった。分身が直して push したなら、「PR を見る」の差分を新しい版に読み直す
    if (prev.running && prev.running !== s.running) review.ran(prev.running);
    // 動き終わりが CI 待ちなら、ここから 2 分あけて続ける（待ち始めは、最初に見たときから数える）
    if (s.lastStatus?.status === 'waiting_ci') continueCiWait();
    void renderList(true);
    // 選んでいる課題の動き始め・止まりだけが面を変える。他の課題の実行で書きかけの返答を消さない
    if (view === 'diagram' && shouldRedrawDetail(selected, prev, s))
      void renderPane();
    else refreshRunRow();
  });
  window.addEventListener('twin:config', () => void renderList());
  // 設定の画面を開いたら、数えている返答は、見えない所で渡さない
  window.addEventListener('twin:settings', () => flow.recheck());

  void window.twin.runState().then((s) => {
    runState = s;
    noteRunning(s);
    drawList();
  });
  showView();
  void renderList();
}
