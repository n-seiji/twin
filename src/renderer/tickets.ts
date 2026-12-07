import { chatResizeHandle } from './chat-resize';
import {
  KIND_NAME,
  TICKET_KINDS,
  type RunEvent,
  type RunState,
  type Ticket,
  type TicketAsk,
  type TicketComment,
  type TicketDetail,
  type TicketKind,
} from '../shared/types';
import { mountChat } from './chat-view';
import { homeView } from './home-view';
import { boardView } from './board-view';
import { commentBody, pullRequestSection } from './body-view';
import {
  headlineDue,
  isWaiting,
  localizeStages,
  routeSteps,
  stageLabel,
} from './home';
import {
  EMPTY_MEMORY,
  buildQueue,
  deferConsultation,
  separateTickets,
  type QueueEntry,
} from './consultation-queue';
import type { CardDeps, ConsultDetail } from './consultation-card';
import { waitForRun, type ApplyDeps } from './bundle-apply';
import { currentEscalation, parseEscalation } from './escalation-view';
import { chevronLeft, clear, el, errorText } from './dom';
import { answerPanel } from './answer-panel';
import { permitSignature } from '../shared/permit';
import {
  CI_GIVE_UP_TEXT,
  CI_WAIT_TEXT,
  ciWaitStep,
  type CiWatch,
} from './ci-wait';
import { commentAuthorLabel, shortTime, summarizeJourney } from './journey';
import { latestWins, shouldRedrawDetail } from './latest';
import { newTaskForm } from './new-task-form';
import { ticketGroups } from './ticket-list';
import {
  EMPTY_COMMENTS_TEXT,
  describeAction,
  emptyLogText,
  liveLine,
  stripMarkers,
  summarizeRun,
} from './run-view';

type ViewId = 'home' | 'board';
const VIEW_KEY = 'twin.view';
function loadView(): ViewId {
  try {
    return localStorage.getItem(VIEW_KEY) === 'board' ? 'board' : 'home';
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

/** チケット一覧と詳細（仕様書 15 章）。データは GitHub Issue からだけ得る */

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

type Tab = 'log' | 'comments';

/** 左の一覧（sidebar）と、右の詳細（detail）。両方を同時に見せる */
export function mountTickets(
  sidebar: HTMLElement,
  detailRoot: HTMLElement,
): void {
  let selected: string | undefined;
  // 何も選んでいないときの右側: ホーム（1 件ずつ）かボード（全件を段階の列で）。最後に見た方を覚える
  let view = loadView();
  let expandDone = false;
  let renderedId: string | undefined;
  let tickets: Ticket[] = [];
  let tab: Tab = 'log';
  const detailReq = latestWins();
  const listReq = latestWins();
  // 判断待ちの相談の見出しとおすすめ。ホームと左の一覧に出す。詳細を読まないと分からないので、判断待ちのものだけ、一覧のあとで読む。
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
  let showAllWaiting = false;
  const queueNow = () => {
    const entries: QueueEntry[] = tickets
      .filter((t) => isWaiting(t, runState.running))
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
  const cardDeps: CardDeps = {
    detailOf,
    headlineOf: (t) => askOf(t)?.headline || undefined,
    open: (id) => show(id),
    defer: (c) => {
      queueMemory = deferConsultation(queueMemory, c);
      drawList();
    },
    leaveOut: (ts) => {
      queueMemory = separateTickets(queueMemory, ts);
    },
    redraw: () => {
      if (!selected) renderIdle();
    },
    apply: applyDeps,
    reread: (t) => window.twin.getTicket(t.id),
    errorOf: (t) => detailFailures.get(t.id)?.message,
    refresh: () => void renderList(true),
  };

  // 分身がもう動いた課題か（「始める」と「続きを進める」の出し分けと、空の案内に使う）
  let started = false;

  const show = (id?: string) => {
    selected = id;
    // 詳細を離れたあとに遅れて返った getTicket が、ホームの上に描かれないようにする
    if (!id) detailReq.cancel();
    drawList();
    void renderDetail();
    window.dispatchEvent(
      new CustomEvent('twin:ticket-selected', { detail: { id, view } }),
    );
  };
  // サイドバーの「ホーム」「ボード」と名前。設定の画面を開いているときも、その画面が出る
  const showView = (next: ViewId) => {
    view = next;
    saveView(next);
    show();
  };
  window.addEventListener('twin:go-home', () => showView('home'));
  window.addEventListener('twin:go-board', () => showView('board'));

  // ---- 一覧 ----
  const listStatus = el('span', { class: 'muted' });
  const groupsBox = el('div', { class: 'groups' });

  const openDone = new Set<string>();
  const newTask = newTaskForm({
    refresh: () => renderList(),
    start: (id) => startRun(id),
    open: (id) => show(id),
  });

  // 読み直しが飛んでいる数。自動の読み直しは、飛んでいるあいだは重ねない
  let listLoading = 0;
  const refreshButton = el(
    'button',
    {
      type: 'button',
      class: 'secondary small',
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
      listStatus.textContent = '「設定」で扱うリポジトリを追加してください';
      return;
    }
    if (!background) listStatus.textContent = '読み込み中…';
    try {
      const fetched = await window.twin.listTickets();
      if (!listReq.isLatest(seq)) return;
      tickets = fetched;
      drawList();
      loadHeadlines();
      loadDetails();
      refreshButton.title = `最後に読み直した時刻: ${new Date().toLocaleTimeString()}`;
      listStatus.textContent = tickets.length
        ? ''
        : '分身に任せた Issue（twin ラベル付き）はまだありません';
    } catch (error) {
      if (!listReq.isLatest(seq)) return;
      listStatus.textContent = `読み込めませんでした: ${errorText(error)}`;
    }
  };

  // repo ごとにまとめる。順番は一覧（更新が新しい順）に最初に出た順
  const drawList = () => {
    clear(
      groupsBox,
      ...ticketGroups({
        tickets,
        selected,
        runningId: runState.running,
        headlineOf: (t) => askOf(t)?.headline,
        // 判断待ちの印を濃くするのは、ホームがいま出している相談のチケットだけ
        focusIds: new Set(queueNow()[0]?.tickets.map((t) => t.id)),
        openDone,
        select: show,
      }),
    );
    if (!selected) renderIdle();
  };

  clear(
    sidebar,
    newTask.root,
    el('div', { class: 'row between list-tools' }, listStatus, refreshButton),
    groupsBox,
  );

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

  // ---- 詳細 ----
  const nowBox = el('section', { class: 'now' });
  const logList = el('div', { class: 'log' });

  const eventLine = (e: RunEvent) =>
    el(
      'div',
      { class: `ev ev-${e.kind}` },
      el('time', {}, new Date(e.at).toLocaleTimeString()),
      ' ',
      e.kind === 'stage' ? localizeStages(e.text) : e.text,
    );

  // 連続する tool は 1 つの <details> に畳む。最新のまとまりだけ開いておき、過去分は閉じたままにする
  const groupBody = (entries: RunEvent[], latest: boolean) => {
    const nodes: Node[] = [];
    for (let i = 0; i < entries.length; ) {
      const e = entries[i]!;
      if (e.kind === 'agent') {
        nodes.push(el('p', { class: 'thought' }, e.text));
        i++;
      } else if (e.kind === 'tool') {
        const run: RunEvent[] = [];
        while (i < entries.length && entries[i]!.kind === 'tool')
          run.push(entries[i++]!);
        nodes.push(
          el(
            'details',
            { class: 'tools', open: latest && i === entries.length },
            el('summary', {}, `道具を ${run.length} 回使った`),
            ...run.map(eventLine),
          ),
        );
      } else {
        nodes.push(eventLine(e));
        i++;
      }
    }
    return nodes;
  };

  const renderLog = (id: string) => {
    const { current, stages } = summarizeRun(events.get(id) ?? []);
    const running = runState.running === id;
    // 読み返している最中は一番下へ飛ばさない
    const atBottom =
      logList.scrollHeight - logList.scrollTop - logList.clientHeight < 24;
    clear(
      nowBox,
      ...(running && current
        ? [
            el(
              'h3',
              {},
              'いま考えていること',
              current.stage
                ? el('span', { class: 'count' }, stageLabel(current.stage))
                : null,
              el('i', { class: 'live-dot' }),
            ),
            current.thought
              ? el('p', { class: 'now-thought' }, current.thought)
              : el(
                  'p',
                  { class: 'now-thought' },
                  current.action
                    ? describeAction(current.action)
                    : '作業しています',
                ),
            current.thought && current.action
              ? el(
                  'div',
                  { class: 'now-action' },
                  describeAction(current.action),
                )
              : null,
            current.action
              ? el(
                  'details',
                  { class: 'now-raw' },
                  el('summary', {}, '詳細'),
                  el('pre', {}, current.action),
                )
              : null,
          ]
        : []),
    );
    clear(
      logList,
      ...(stages.length
        ? stages.map((g, i) =>
            el(
              'div',
              { class: 'stage-group' },
              el('h4', {}, g.stage ? stageLabel(g.stage) : 'その他'),
              ...groupBody(g.entries, i === stages.length - 1),
            ),
          )
        : [
            el(
              'p',
              { class: 'empty' },
              running
                ? '分身が作業を始めています。記録がここに出てきます。'
                : emptyLogText(started),
            ),
          ]),
    );
    if (atBottom) logList.scrollTop = logList.scrollHeight;
  };

  /** CI の結果待ちで止まっている課題（あきらめたものは除く） */
  const ciWaitingId = () =>
    runState.lastStatus?.status === 'waiting_ci' &&
    !ciGaveUp.has(runState.lastStatus.ticket)
      ? runState.lastStatus.ticket
      : undefined;

  // 詳細を描き直さずに、他の課題の実行で変わる所（ボタンの無効と一言）だけ直す
  let runButton: HTMLButtonElement | undefined;
  let runNote: HTMLElement | undefined;
  const runNoteText = (id: string) => {
    if (runState.running === id) return '実行中…';
    if (runState.running) return `${runState.running} を実行中`;
    if (ciGaveUp.has(id)) return CI_GIVE_UP_TEXT;
    return runState.lastStatus?.ticket === id
      ? (STATUS_TEXT[runState.lastStatus.status] ?? '')
      : '';
  };
  const refreshRunRow = () => {
    if (!selected) return;
    if (runButton) runButton.disabled = Boolean(runState.running);
    if (runNote) runNote.textContent = runNoteText(selected);
  };

  // 「分身に聞く」は 1 度だけ作る（ホームは読み直しのたびに描き直すので、入力と会話を持たせておく）
  const chat = mountChat({ tickets: () => tickets, open: (id) => show(id) });
  const chatHandle = chatResizeHandle();

  const renderHome = () => {
    renderedId = undefined;
    detailRoot.classList.remove('board-mode');
    detailRoot.classList.add('home-mode');
    clear(
      detailRoot,
      el(
        'div',
        { class: 'home-layout' },
        homeView({
          tickets,
          runningId: runState.running,
          askOf,
          ciWaitingId: ciWaitingId(),
          runningSince: (id) => runningSince.get(id),
          eventsOf: (id) => events.get(id) ?? [],
          open: show,
          queue: queueNow(),
          card: cardDeps,
          showAll: showAllWaiting,
          toggleShowAll: () => {
            showAllWaiting = !showAllWaiting;
            renderHome();
          },
        }),
        chatHandle,
        chat.root,
      ),
    );
    chat.refresh();
  };

  const renderBoard = () => {
    renderedId = undefined;
    detailRoot.classList.remove('home-mode');
    detailRoot.classList.add('board-mode');
    // 描き直しても、見ていた位置（横と、列ごとの縦）を保つ
    const was = detailRoot.querySelector('.board');
    const scrolls = {
      left: was?.scrollLeft ?? 0,
      tops: [...detailRoot.querySelectorAll('.col-cards')].map(
        (n) => n.scrollTop,
      ),
    };
    clear(
      detailRoot,
      boardView({
        tickets,
        runningId: runState.running,
        askOf,
        ciWaitingId: ciWaitingId(),
        eventsOf: (id) => events.get(id) ?? [],
        open: show,
        expandDone,
        toggleDone: () => {
          expandDone = !expandDone;
          renderBoard();
        },
      }),
    );
    const board = detailRoot.querySelector('.board');
    if (board) board.scrollLeft = scrolls.left;
    detailRoot
      .querySelectorAll('.col-cards')
      .forEach((n, i) => (n.scrollTop = scrolls.tops[i] ?? 0));
  };
  const renderIdle = () => (view === 'board' ? renderBoard() : renderHome());

  const renderDetail = async () => {
    const id = selected;
    if (!id) return renderIdle();
    const seq = detailReq.begin();
    detailRoot.classList.remove('home-mode', 'board-mode');
    // 同じチケットの描き直しでは、読み込み中の表示に差し替えない（画面が一瞬空になる）
    if (renderedId !== id)
      clear(detailRoot, el('p', { class: 'muted' }, '読み込み中…'));
    let detail: TicketDetail;
    try {
      // アプリを起動し直すと画面の記録は空になる。無いときだけ、保存したログから読み戻す
      const restored = events.has(id)
        ? undefined
        : window.twin.runLog(id).catch(() => [] as RunEvent[]);
      detail = await window.twin.getTicket(id);
      if (restored && !events.has(id)) events.set(id, await restored);
    } catch (error) {
      if (detailReq.isLatest(seq))
        clear(detailRoot, el('p', { class: 'muted' }, errorText(error)));
      return;
    }
    if (!detailReq.isLatest(seq)) return;
    const t = detail.ticket;
    const running = runState.running === id;
    const busy = Boolean(runState.running) && !running;
    // 実行中は、Issue のラベルがまだ残っていても答えさせない
    const answering = t.state === 'open' && t.needsHuman && !running;
    started = t.stage !== 'problem' || detail.comments.some((c) => c.byTwin);

    const tabButton = (id: Tab, label: string) =>
      el(
        'button',
        {
          type: 'button',
          class: 'tab',
          role: 'tab',
          'data-tab': id,
          onclick: () => setTab(id),
        },
        label,
      );
    const tabs = [
      tabButton('log', '実行の記録'),
      tabButton(
        'comments',
        `経緯（Issue のコメント ${detail.comments.length} 件）`,
      ),
    ];
    const panes: Record<Tab, HTMLElement> = {
      log: el('div', { class: 'pane' }, logList),
      comments: el(
        'div',
        { class: 'pane' },
        detail.comments.length
          ? el('ol', { class: 'comments' }, ...detail.comments.map(commentItem))
          : el('p', { class: 'empty' }, EMPTY_COMMENTS_TEXT),
      ),
    };
    const setTab = (next: Tab) => {
      tab = next;
      for (const b of tabs) {
        const active = b.dataset.tab === tab;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      }
      panes.log.hidden = tab !== 'log';
      panes.comments.hidden = tab !== 'comments';
    };

    const scrollTop = detailRoot.parentElement?.scrollTop ?? 0;
    runButton = undefined;
    runNote = el('span', { class: 'muted' }, runNoteText(id));
    clear(
      detailRoot,
      el(
        'header',
        { class: 'detail-head' },
        el(
          'button',
          { type: 'button', class: 'link back', onclick: () => show() },
          chevronLeft(),
          view === 'board' ? 'ボードへ' : 'ホームへ',
        ),
        el('h2', { class: 'ticket-title' }, t.title),
        el(
          'p',
          { class: 'muted' },
          el(
            'a',
            {
              href: '#',
              onclick: (e: Event) => {
                e.preventDefault();
                void window.twin.openGitHub(t.url);
              },
            },
            `${t.repo}#${t.number}`,
          ),
          t.state === 'closed' ? ' ・ 閉じています' : '',
        ),
        el(
          'div',
          { class: 'stage-row' },
          stageBar(t, answering),
          kindSelect(t, running, () => void renderDetail()),
        ),
        el(
          'div',
          { class: 'row run-row' },
          running
            ? el(
                'button',
                {
                  type: 'button',
                  class: 'danger',
                  onclick: () => void window.twin.stopRun(),
                },
                '中止',
              )
            : t.stage === 'done' || t.state === 'closed'
              ? null
              : answering
                ? null
                : (runButton = el(
                    'button',
                    {
                      type: 'button',
                      disabled: busy,
                      onclick: () => {
                        void startRun(id).catch((e: unknown) =>
                          addEvent({
                            ticket: id,
                            kind: 'error',
                            text: errorText(e),
                            at: new Date().toISOString(),
                          }),
                        );
                      },
                    },
                    started ? '続きを進める' : '始める',
                  )),
          runNote,
        ),
      ),
      journeySection(
        summarizeJourney(
          t,
          detail.comments,
          detail.pullRequests,
          ciWaitingId() === id,
        ),
      ),
      answering
        ? answerPanel(
            t,
            detail.comments,
            detail.pullRequests,
            detail.permit,
            detail.operations,
            detail.canOpenPullRequest,
          )
        : null,
      requestSection(t.body),
      // 相談に答えるときは、PR は相談の中に出している
      pullRequestSection(
        answering ? [] : detail.pullRequests,
        detail.pullRequestErrors,
      ),
      nowBox,
      el('div', { class: 'tabs', role: 'tablist' }, ...tabs),
      panes.log,
      panes.comments,
    );
    renderedId = id;
    setTab(tab);
    renderLog(id);
    if (detailRoot.parentElement)
      detailRoot.parentElement.scrollTop = scrollTop;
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
    if (selected === e.ticket) renderLog(e.ticket);
    // ホームの実行中の行は、描き直さず文だけ差し替える（畳んだ「完了」の開閉を保つ）
    else if (!selected && runState.running === e.ticket)
      for (const n of detailRoot.querySelectorAll<HTMLElement>('.live-line'))
        if (n.dataset.ticket === e.ticket) n.textContent = liveLine(list);
    // ステージが変わったら Issue を読み直す
    if (
      selected === e.ticket &&
      (e.kind === 'stage' || e.kind === 'escalated') &&
      /進めています|戻ります|広げます|本人に確認/.test(e.text)
    )
      void renderDetail();
  };

  window.twin.onRunEvent(addEvent);
  // 実行の開始・終了で、Issue のラベル（要判断）と一覧の並びが変わるので、どちらも読み直す
  window.twin.onRunState((s) => {
    const prev = runState;
    runState = s;
    noteRunning(s);
    // 動き終わりが CI 待ちなら、ここから 2 分あけて続ける（待ち始めは、最初に見たときから数える）
    if (s.lastStatus?.status === 'waiting_ci') continueCiWait();
    void renderList(true);
    // 選んでいる課題の動き始め・止まりだけが詳細を変える。他の課題の実行で書きかけの返答を消さない
    if (shouldRedrawDetail(selected, prev, s)) void renderDetail();
    else refreshRunRow();
  });
  window.addEventListener('twin:config', () => void renderList());

  void window.twin.runState().then((s) => {
    runState = s;
    noteRunning(s);
    drawList();
  });
  renderIdle();
  window.dispatchEvent(
    new CustomEvent('twin:ticket-selected', {
      detail: { id: undefined, view },
    }),
  );
  void renderList();
}

function stageBar(t: Ticket, waiting: boolean): HTMLElement {
  const steps = routeSteps(t.route, t.stage, t.kind);
  return el(
    'ol',
    { class: `stagebar${waiting ? ' has-note' : ''}` },
    ...steps.map((s, i) =>
      el(
        'li',
        { class: `${s.state}${i >= steps.length / 2 ? ' late' : ''}` },
        s.label,
        waiting && s.state === 'current'
          ? el(
              'span',
              { class: 'stage-note' },
              'ここで止まっています（あなたの判断待ち）',
            )
          : null,
      ),
    ),
  );
}

/** 夜のあいだに何があったかを、上から 3〜6 行で読めるようにする */
function journeySection(lines: string[]): HTMLElement | null {
  if (!lines.length) return null;
  return el(
    'section',
    { class: 'journey' },
    el('h3', {}, 'ここまでの流れ'),
    el('ul', {}, ...lines.map((l) => el('li', {}, l))),
  );
}

const KIND_CHANGE_CONFIRM =
  '種類を変えると、段階を組み直して進め直します。変えますか？';

/** 種類の選択。選び直すと手順（ステージバー）が変わるので、確かめてから変える。実行中は変えられない。種類が無い（振り分け前の）チケットには出さない */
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
    ...TICKET_KINDS.map((k) => el('option', { value: k }, KIND_NAME[k])),
  );
  select.value = t.kind;
  return el('label', { class: 'kind-field' }, el('span', {}, '種類'), select);
}

/** Issue 本人の文章（依頼）。長いときは数行で畳み、「全文を読む」で開く */
function requestSection(body: string): HTMLElement {
  const text = stripMarkers(body);
  const box = el(
    'div',
    { class: 'request-body clamped' },
    text ? commentBody(text) : el('p', { class: 'muted' }, '本文はありません'),
  );
  const toggle = el(
    'button',
    {
      type: 'button',
      class: 'link more',
      hidden: true,
      onclick: () => {
        const folded = box.classList.toggle('clamped');
        toggle.textContent = folded ? '全文を読む' : '閉じる';
      },
    },
    '全文を読む',
  );
  // 描いたあとで高さを測り、はみ出すときだけ畳んで見せる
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
  const text = stripMarkers(c.body);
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
    commentBody(text),
    kind === 'decision'
      ? el(
          'div',
          { class: 'muted' },
          `賛成 ${c.thumbsUp} ・ 反対 ${c.thumbsDown}`,
        )
      : null,
  );
}
