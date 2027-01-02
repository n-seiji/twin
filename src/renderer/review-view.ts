import type { PullRequest, Ticket } from '../shared/types';
import type {
  ReviewGroup,
  TicketDiff,
  TicketDiffResult,
} from '../shared/ticket-diff';
import { entryViews, type ConversationDeps } from './conversation-view';
import { el, errorText } from './dom';
import type { ReplyFlow, ReplyTarget } from './reply-flow';
import {
  NO_CONSULT_NOTE,
  NO_OPTION_NOTE,
  createBand,
  type Band,
} from './review-band';
import { createComments } from './review-comments';
import type { LineRef } from './review-diff';
import { UNCHANGED_TEXT, drawHead } from './review-head';
import { decideLoad } from './review-load';
import { drawMain } from './review-main';
import { drawNav } from './review-nav';
import { composeFixReply, tooLong, type ReviewComment } from './review-send';
import {
  commandOf,
  firstUnseen,
  groupsKey,
  placeFromText,
  step,
  toggleSeen,
  type ReviewPosition,
} from './review-state';
import { loadSeen, saveSeen, type KeyValueStore } from './review-store';
import './review.css';

/**
 * 「PR を見る」画面。チケットの一覧の下の全面に、チケットの変更を、意味のあるまとまりごとに 1 つずつ出す（仕様書 15 章）。
 * 1 度作ったら、描き直しや実行の知らせでは作り直さない（選んだ行、書きかけの指摘、スクロール、畳んだファイルを保つ）。
 * 差分を読み直すのは、開いたとき、「読み直す」、変更の先頭のコミットが変わったとき（実行が止まったとき）だけ。
 * 指摘を渡し終えたあとの片付け（どの指摘を一覧から外すか）は、画面の外でも起きるので host が決める
 */

export interface ReviewConsult {
  target: ReplyTarget;
  /** 指摘を渡せる選択肢の番号（その相談に無ければ undefined） */
  optionNumber: number | undefined;
  /** マージの確認か（全部見たとき、確認へ戻る道を出すか） */
  isMerge: boolean;
}

export interface ReviewDeps {
  ticket: Ticket;
  pr: PullRequest | undefined;
  notice?: string;
  load(): Promise<TicketDiffResult>;
  consult(): ReviewConsult | undefined;
  isMerge(): boolean;
  flow: ReplyFlow;
  conversation: ConversationDeps;
  store: KeyValueStore;
  back(): void;
  toConsult(): void;
  /** 全体を GitHub で開く（開く道は、ほかの画面と同じ） */
  openGitHub(url: string): void;
}

export interface ReviewView {
  root: HTMLElement;
  /** 指摘の入力（受け取った内容と数える行を含む）。これが画面の中にあるときだけ、数えている返答を渡せる */
  input: HTMLElement;
  reload(silent: boolean): Promise<void>;
  /** 相談の有無や中身が変わったので、渡せるかを見直す */
  refresh(updated?: boolean): void;
  /** 一覧にある指摘 */
  comments(): readonly ReviewComment[];
  /** 渡し終えた指摘を、一覧から外す（渡している間に足した指摘は、まだ渡していないので残す） */
  removeSent(ids: readonly string[]): void;
  dispose(): void;
}

const SENT_TEXT =
  '分身に渡しました。直し終わると、この画面の差分を新しい版に読み直します';
const TOO_LONG_TEXT =
  '指摘が長すぎて、1 度には渡せません。分けて渡してください';
const THREAD_MAX = 6;

export function createReviewView(deps: ReviewDeps): ReviewView {
  const { ticket, flow, store } = deps;
  let diff: TicketDiff | undefined;
  let lastHead: string | undefined;
  let failure: string | undefined;
  let loading = true;
  let pos: ReviewPosition = { current: 0, seen: new Set() };
  let updated: 'head' | 'groups' | undefined;
  let selected: LineRef | undefined;
  /** 本人が「PR 全体への指摘にする」を押した（この文を加えるか空にするまで） */
  let whole = false;
  let note: string | undefined;
  let rejection: string | undefined;
  let unsaved = false;
  let checked: string | undefined;
  let boxes: ReturnType<typeof drawMain>;
  let seq = 0;
  let nextId = 0;
  let disposed = false;
  const collapsed = new Map<string, boolean>();

  const groups = (): ReviewGroup[] => diff?.groups ?? [];

  // ---- 骨組み（1 度だけ作る） ----
  const head = el('header', { class: 'rv-head' });
  const nav = el('nav', { class: 'rv-groups', 'aria-label': '変更のまとまり' });
  const main = el('section', { class: 'rv-main' });
  const scroller = el(
    'div',
    { class: 'rv-body' },
    el('div', { class: 'rv-grid' }, nav, main),
  );
  // 指摘を足す・消す・外すたびに、覚えて、画面に出す。note は、直前の操作の案内なので、操作のたびに消える
  const comments = createComments(
    store,
    ticket.id,
    (saved) => {
      unsaved = !saved;
      rejection = undefined;
      note = undefined;
      boxes?.syncComments();
      syncBand();
    },
    () => `${Date.now()}-${nextId++}`,
  );
  const band: Band = createBand(
    {
      submit: (text, andSend) => submit(text, andSend),
      edit: () => {
        clearRejection();
        const empty = !band.draft().trim();
        if (empty) whole = false;
        if (!outsideGroup()) return;
        if (empty) select(undefined);
        else band.target(destination());
      },
      remove: (id) => comments.remove(id),
      clearSelection: () => {
        select(undefined);
        whole = true;
      },
    },
    flow,
  );
  const root = el('div', { class: 'rv' }, head, scroller, band.root);

  // ---- 状態 ----
  const total = () => groups().length;
  const savePosition = () => {
    if (diff)
      saveSeen(store, ticket.id, diff.head, groupsKey(diff.groups), pos.seen);
  };

  const cannotSend = (): string | undefined => {
    const c = deps.consult();
    if (!c) return NO_CONSULT_NOTE;
    return c.optionNumber === undefined ? NO_OPTION_NOTE : undefined;
  };

  /** この画面の指摘を渡している途中か。ホームや面の返事・質問の途中では、指摘を書き溜められる */
  const sendingComments = () => {
    const { phase } = flow.state();
    return phase.kind !== 'idle' && phase.place === 'review';
  };

  function outsideGroup() {
    return selected && !groups()[pos.current]?.files.includes(selected.path);
  }

  function destination(): LineRef | undefined {
    if (!outsideGroup() || !diff) return selected;
    const line = placeFromText(diff.files, band.draft());
    return line ? { ...line, removed: false } : selected;
  }

  function clearRejection() {
    if (!rejection) return;
    rejection = undefined;
    syncBand();
  }

  function syncBand() {
    band.target(destination());
    band.sync({
      comments: comments.list(),
      head: diff?.head ?? '',
      cannotSend: cannotSend(),
      busy: flow.state().phase.kind !== 'idle',
      locked: sendingComments(),
      warning: [
        rejection,
        unsaved
          ? '指摘の変更を保存できませんでした。開き直すと今回の変更は失われます。'
          : '',
      ]
        .filter(Boolean)
        .join(' '),
      note: deps.notice ?? note,
      key: deps.consult()?.target.key ?? '',
    });
    syncThread();
  }

  function syncThread() {
    const target = deps.consult()?.target;
    if (!target) return band.thread([]);
    const { entries } = flow.state();
    const at = Math.min(flow.anchor(target.key), entries.length);
    band.thread(
      entryViews(entries.slice(at).slice(-THREAD_MAX), deps.conversation),
    );
  }

  // ---- 描く ----
  const drawHeadNow = () =>
    drawHead(
      head,
      { ticket, pr: deps.pr, diff, loading, updated, checked },
      { back: deps.back, reload: () => void reload(false) },
    );

  const drawNavNow = () =>
    drawNav(nav, { groups: groups(), files: diff?.files ?? [], pos }, (i) =>
      goto(i),
    );

  function drawMainNow() {
    boxes?.dispose();
    boxes = drawMain(
      main,
      {
        diff,
        failure,
        pos,
        isMerge: deps.isMerge(),
        prUrl: deps.pr?.url,
      },
      {
        scroller,
        collapsed,
        comments: comments.list,
        selected: () => selected,
      },
      {
        mark: () => mark(),
        go: (next) => go(next),
        toConsult: deps.toConsult,
        openGitHub: deps.openGitHub,
      },
    );
  }

  function drawAll() {
    drawHeadNow();
    drawNavNow();
    drawMainNow();
    syncBand();
  }

  // ---- 操作 ----
  function go(next: ReviewPosition, focusSeen = true) {
    const moved = next.current !== pos.current;
    if (!moved && next.seen === pos.seen) return;
    pos = next;
    savePosition();
    if (moved) {
      if (!band.draft().trim() || commandOf(band.draft())) select(undefined);
      else band.target(destination());
    }
    drawNavNow();
    if (!moved) {
      boxes?.refreshFoot(pos, deps.isMerge(), deps.pr?.url);
      return;
    }
    drawMainNow();
    scroller.scrollTop = 0;
    if (focusSeen)
      main
        .querySelector<HTMLElement>('.rv-seenb')
        ?.focus({ preventScroll: true });
  }
  const goto = (i: number) => go({ ...pos, current: i });
  const mark = (focusSeen = true) => {
    if (diff) go(toggleSeen(pos, total()), focusSeen);
  };

  function select(ref: LineRef | undefined) {
    const same =
      ref &&
      selected &&
      ref.path === selected.path &&
      ref.line === selected.line &&
      ref.removed === selected.removed;
    selected = same ? undefined : ref;
    whole = false;
    boxes?.select(selected);
    syncBand();
    if (selected) band.focus();
  }

  main.addEventListener('click', (e) => {
    const row = (e.target as Element).closest<HTMLElement>('tr.rv-row');
    const path = row?.closest<HTMLElement>('.rv-file')?.dataset.path;
    if (!row || path === undefined || !row.dataset.ln) return;
    // 文字を選んでいる途中の離しは、行を指したことにしない
    if (window.getSelection()?.toString()) return;
    select({
      path,
      line: Number(row.dataset.ln),
      removed: 'old' in row.dataset,
    });
  });

  // ---- 指摘と、渡す ----
  /** 入力欄の文。「見た」「次」は指摘にせず操作にする。入力欄を空にするなら true */
  function submit(text: string, andSend: boolean): boolean {
    const said = commandOf(text);
    if (said) {
      clearRejection();
      // 見た印を付けるだけ（付いているまとまりに言っても、外さない）
      if (said === 'seen') {
        if (!pos.seen.has(pos.current)) mark(false);
      } else go(step(pos, total()), false);
      if (outsideGroup()) select(undefined);
      return true;
    }
    // Enter からの追加も止める。渡す文と同じ指摘を足すと、未送信の分まで一覧から外れる
    if (sendingComments()) return false;
    if (text.trim()) {
      rejection = comments.add(text, whole ? null : destination(), {
        head: diff?.head ?? '',
        files: diff?.files ?? [],
      });
      if (rejection) {
        syncBand();
        return false;
      }
      if (selected) select(undefined);
      whole = false;
    } else if (!andSend || !comments.list().length) return false;
    if (andSend) send();
    return true;
  }

  /**
   * 集めた指摘を、打った文の流れに渡す。渡せなかった文は、指摘が一覧に残っているので、入力の下書きには戻さない（keep）。
   * 一覧から外すのは、返答が実際に渡されたあと（host.answered）だけ
   */
  function send() {
    const c = deps.consult();
    // 渡している途中に、もう 1 つ渡さない
    if (flow.state().phase.kind !== 'idle') return;
    if (!c || c.optionNumber === undefined || !comments.list().length) return;
    clearRejection();
    const head = diff?.head;
    const typed = composeFixReply(c.optionNumber, comments.list(), head);
    note = tooLong(typed) ? TOO_LONG_TEXT : undefined;
    if (note) return syncBand();
    void flow.submit(typed, c.target, {
      place: 'review',
      keep: true,
      isCurrent: () => !disposed && diff?.head === head,
    });
  }

  const stop = flow.subscribe((change) => {
    if (disposed || change === 'tick' || change === 'preview') return;
    syncBand();
  });

  // ---- 読み込み ----
  function adopt(next: TicketDiff) {
    const first = !diff;
    const headMoved = lastHead !== undefined && lastHead !== next.head;
    lastHead = next.head;
    const loaded = loadSeen(
      store,
      ticket.id,
      next.head,
      groupsKey(next.groups),
      next.groups.length,
    );
    diff = next;
    failure = undefined;
    note = undefined;
    updated = loaded.changed ?? (headMoved ? 'head' : undefined);
    pos = {
      seen: loaded.seen,
      current: first
        ? firstUnseen(loaded.seen, next.groups.length)
        : Math.min(pos.current, next.groups.length - 1),
    };
    if (headMoved) {
      collapsed.clear();
      selected = undefined;
    }
  }

  async function reload(silent: boolean): Promise<void> {
    const mine = ++seq;
    loading = true;
    checked = undefined;
    if (!silent) drawHeadNow();
    let result: TicketDiffResult;
    try {
      result = await deps.load();
    } catch (e) {
      result = {
        ok: false,
        error: { kind: 'git_failed', message: errorText(e) },
      };
    }
    if (mine !== seq || disposed) return;
    loading = false;
    const next = decideLoad(diff, result, silent);
    switch (next.kind) {
      case 'keep':
      case 'same':
        if (next.kind === 'same' && !silent) checked = UNCHANGED_TEXT;
        return refresh(true);
      case 'failed':
        failure = next.text;
        selected = undefined;
        diff = undefined;
        return drawAll();
      case 'adopt':
        adopt(next.diff);
        return drawAll();
    }
  }

  function refresh(updated = false) {
    if (updated) drawHeadNow();
    boxes?.refreshFoot(pos, deps.isMerge(), deps.pr?.url);
    syncBand();
  }

  drawAll();

  return {
    root,
    input: band.root,
    reload,
    refresh,
    comments: comments.list,
    removeSent(ids) {
      comments.drop(ids);
      note = SENT_TEXT;
      syncBand();
    },
    dispose() {
      disposed = true;
      stop();
      band.dispose();
      boxes?.dispose();
    },
  };
}
