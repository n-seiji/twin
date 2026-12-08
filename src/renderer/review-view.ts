import type { PullRequest, Ticket } from '../shared/types';
import type {
  DiffFile,
  ReviewGroup,
  TicketDiff,
  TicketDiffResult,
} from '../shared/ticket-diff';
import { escapeHiddenChars } from '../shared/printable';
import {
  entryViews,
  statusRow,
  type ConversationDeps,
} from './conversation-view';
import { clear, el, errorText } from './dom';
import { repoName } from './home';
import type { ReplyFlow, ReplyTarget } from './reply-flow';
import {
  NO_CONSULT_NOTE,
  NO_OPTION_NOTE,
  createBand,
  type Band,
} from './review-band';
import { diffBoxes, type DiffBoxes, type LineRef } from './review-diff';
import { composeFixReply, tooLong, type ReviewComment } from './review-send';
import {
  commandOf,
  firstUnseen,
  groupStats,
  groupsKey,
  placeFromText,
  step,
  toggleSeen,
  type ReviewPosition,
} from './review-state';
import {
  loadPending,
  loadSeen,
  savePending,
  saveSeen,
  type KeyValueStore,
} from './review-store';
import './review.css';

/**
 * 「PR を見る」画面。ダイヤの下の全面に、チケットの変更を、意味のあるまとまりごとに 1 つずつ出す（仕様書 15 章）。
 * 1 度作ったら、描き直しや実行の知らせでは作り直さない（選んだ行、書きかけの指摘、スクロール、畳んだファイルを保つ）。
 * 差分を読み直すのは、開いたとき、「読み直す」、変更の先頭のコミットが変わったとき（実行が止まったとき）だけ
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
  load(): Promise<TicketDiffResult>;
  consult(): ReviewConsult | undefined;
  flow: ReplyFlow;
  conversation: ConversationDeps;
  store: KeyValueStore;
  back(): void;
  toConsult(): void;
}

export interface ReviewView {
  root: HTMLElement;
  reload(silent: boolean): Promise<void>;
  /** 相談の有無や中身が変わったので、渡せるかを見直す */
  refresh(): void;
  /** 打った文の返答を渡し終えた */
  answered(): void;
  dispose(): void;
}

const ERROR_TEXT = {
  no_worktree:
    'この変更の作業用のコピーが、この Mac に見つかりません。分身が作業を進めると、ここで見られるようになります',
  no_changes: 'ベースブランチからの変更がありません',
  invalid_ref:
    'このチケットのブランチ名が安全な形ではないので、差分を出せません',
  git_failed: 'git の実行に失敗したので、差分を出せませんでした',
  git_too_old:
    'この Mac の git が古く（2.40 以上が要ります）、差分を出せません。mise で git を入れ直してください',
} as const;

const LOADING_TEXT = '差分を読み込んでいます…';
const UPDATED_TEXT = {
  head: '前に見たときから、変更が更新されています。見た印は付け直しです',
  groups:
    '分身のレビューで、変更のまとまりの分け方が更新されました。見た印は付け直しです',
} as const;
const SENT_TEXT =
  '分身に渡しました。直し終わると、この画面の差分を新しい版に読み直します';
const TOO_LONG_TEXT =
  '指摘が長すぎて、1 度には渡せません。分けて渡してください';
const ALL_SEEN_TEXT =
  '全部のまとまりを見ました。承認の操作はありません（自分の PR は GitHub の決まりで承認できないためです）。';
const MERGE_PENDING_TEXT = 'マージは、分身が出したマージの確認で決めます。';
const MERGE_LATER_TEXT =
  'マージは、分身がマージの確認を出したときに、そこで決めます。';
const UNCHANGED_TEXT = '変更は読み込んだときのままです';
const THREAD_MAX = 6;

export function createReviewView(deps: ReviewDeps): ReviewView {
  const { ticket, flow, store } = deps;
  let diff: TicketDiff | undefined;
  let failure: string | undefined;
  let loading = true;
  let pos: ReviewPosition = { current: 0, seen: new Set() };
  let updated: 'head' | 'groups' | undefined;
  /** 渡している返答に入れた指摘（渡し終えたら、これだけを一覧から外す。渡している間に足した指摘は残す） */
  let sentIds = new Set<string>();
  let comments = loadPending(store, ticket.id);
  let selected: LineRef | undefined;
  let note: string | undefined;
  let checked: string | undefined;
  let sentText: string | undefined;
  let boxes: DiffBoxes | undefined;
  let seq = 0;
  let nextId = 0;
  let disposed = false;
  const collapsed = new Map<string, boolean>();

  const groups = (): ReviewGroup[] => diff?.groups ?? [];
  const filesOf = (g: ReviewGroup): DiffFile[] =>
    (diff?.files ?? []).filter((f) => g.files.includes(f.path));

  // ---- 骨組み（1 度だけ作る） ----
  const head = el('header', { class: 'rv-head' });
  const nav = el('nav', { class: 'rv-groups', 'aria-label': '変更のまとまり' });
  const main = el('section', { class: 'rv-main' });
  const scroller = el(
    'div',
    { class: 'rv-body' },
    el('div', { class: 'rv-grid' }, nav, main),
  );
  const band: Band = createBand({
    submit: (text, andSend) => submit(text, andSend),
    send: () => send(),
    remove: (id) => update(comments.filter((c) => c.id !== id)),
    clearSelection: () => select(undefined),
  });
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

  function syncBand() {
    band.sync({
      selected,
      comments,
      head: diff?.head ?? '',
      cannotSend: cannotSend(),
      busy: flow.state().phase.kind !== 'idle',
      note,
    });
    syncThread();
  }

  function syncThread() {
    const target = deps.consult()?.target;
    if (!target) return band.thread([]);
    const { entries } = flow.state();
    const at = Math.min(flow.anchor(target.key), entries.length);
    band.thread(
      [
        ...entryViews(entries.slice(at).slice(-THREAD_MAX), deps.conversation),
        statusRow(flow, target.key),
      ].filter((n): n is HTMLElement => n !== null),
    );
  }

  function update(next: ReviewComment[]) {
    note = undefined;
    comments = next;
    savePending(store, ticket.id, comments);
    boxes?.syncComments();
    syncBand();
  }

  // ---- 見出し ----
  function drawHead() {
    const pr = deps.pr;
    const added = (diff?.files ?? []).reduce((n, f) => n + f.added, 0);
    const removed = (diff?.files ?? []).reduce((n, f) => n + f.removed, 0);
    const label = `${repoName(ticket.repo)}#${ticket.number}`;
    clear(
      head,
      el(
        'div',
        { class: 'rv-head-row' },
        el(
          'button',
          { type: 'button', class: 'link back', onclick: deps.back },
          `← ${label} に戻る`,
        ),
        el(
          'h1',
          { class: 'rv-title' },
          pr ? `PR #${pr.number}　${pr.title}` : `変更　${ticket.title}`,
        ),
        el(
          'span',
          { class: 'rv-meta' },
          [
            ticket.repo,
            diff ? `+${added} −${removed}` : '',
            diff ? `${diff.files.length} ファイル` : '',
            diff ? diff.head.slice(0, 7) : '',
          ]
            .filter(Boolean)
            .join(' ・ '),
        ),
        el(
          'button',
          {
            type: 'button',
            class: 'secondary small',
            disabled: loading,
            onclick: () => void reload(false),
          },
          '読み直す',
        ),
      ),
      updated
        ? el('p', { class: 'rv-note', role: 'status' }, UPDATED_TEXT[updated])
        : null,
      checked ? el('p', { class: 'rv-note', role: 'status' }, checked) : null,
      diff?.truncated
        ? el(
            'p',
            { class: 'rv-note' },
            '差分が大きいため、一部のファイルや行を省いています',
          )
        : null,
    );
  }

  // ---- まとまりの一覧 ----
  function drawNav() {
    const gs = groups();
    clear(
      nav,
      ...(gs.length
        ? [
            el(
              'div',
              { class: 'rv-count' },
              '見た ',
              el('b', {}, `${pos.seen.size} / ${gs.length}`),
            ),
            ...gs.map((g, i) => {
              const s = groupStats(g, diff?.files ?? []);
              return el(
                'button',
                {
                  type: 'button',
                  class: `rv-gi${i === pos.current ? ' cur' : ''}${pos.seen.has(i) ? ' seen' : ''}`,
                  ...(i === pos.current ? { 'aria-current': 'true' } : {}),
                  onclick: () => goto(i),
                },
                el('i', { 'aria-hidden': 'true' }),
                el('span', {}, escapeHiddenChars(g.title)),
                el('span', { class: 'rv-gstat' }, `+${s.added} −${s.removed}`),
                pos.seen.has(i)
                  ? el('span', { class: 'rv-sr' }, '（見た）')
                  : null,
              );
            }),
          ]
        : []),
    );
  }

  // ---- いまのまとまり ----
  function foot(): HTMLElement {
    const gs = groups();
    const c = deps.consult();
    const seenNow = pos.seen.has(pos.current);
    const all = pos.seen.size === gs.length;
    return el(
      'div',
      { class: 'rv-foot' },
      el(
        'button',
        {
          type: 'button',
          class: `rv-seenb${seenNow ? ' on' : ''}`,
          'aria-pressed': String(seenNow),
          onclick: () => mark(),
        },
        el('i', { 'aria-hidden': 'true' }),
        '見た',
      ),
      all
        ? el(
            'span',
            { class: 'rv-note' },
            ALL_SEEN_TEXT,
            c?.isMerge ? MERGE_PENDING_TEXT : MERGE_LATER_TEXT,
            c?.isMerge
              ? el(
                  'button',
                  { type: 'button', class: 'link', onclick: deps.toConsult },
                  'マージの確認へ',
                )
              : null,
          )
        : pos.current < gs.length - 1
          ? el(
              'button',
              {
                type: 'button',
                class: 'secondary small',
                onclick: () => go(step(pos, gs.length)),
              },
              `次: ${escapeHiddenChars(gs[pos.current + 1]!.title)} →`,
            )
          : null,
    );
  }

  function drawMain() {
    boxes?.dispose();
    boxes = undefined;
    if (failure !== undefined || !diff) {
      return clear(
        main,
        el(
          'p',
          { class: failure ? 'rv-error' : 'rv-note', role: 'status' },
          failure ?? LOADING_TEXT,
        ),
      );
    }
    const g = groups()[pos.current];
    if (!g)
      return clear(main, el('p', { class: 'rv-note' }, ERROR_TEXT.no_changes));
    boxes = diffBoxes(filesOf(g), {
      scroller,
      collapsed,
      comments: () => comments,
      selected: () => selected,
    });
    clear(
      main,
      el('p', { class: 'rv-summary' }, escapeHiddenChars(g.summary)),
      ...boxes.nodes,
      foot(),
    );
  }

  function drawAll() {
    drawHead();
    drawNav();
    drawMain();
    syncBand();
  }

  // ---- 操作 ----
  function go(next: ReviewPosition, focusSeen = true) {
    const moved = next.current !== pos.current;
    pos = next;
    savePosition();
    if (moved) select(undefined);
    drawNav();
    drawMain();
    if (moved) scroller.scrollTop = 0;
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

  function addComment(text: string) {
    const at: LineRef | undefined =
      selected ??
      (diff ? withRemoved(placeFromText(diff.files, text)) : undefined);
    const c: ReviewComment = {
      id: `${Date.now()}-${nextId++}`,
      text: text.trim(),
      head: diff?.head ?? '',
      ...(at
        ? {
            path: at.path,
            line: at.line,
            ...(at.removed ? { removed: true } : {}),
          }
        : {}),
    };
    selected = undefined;
    boxes?.select(undefined);
    update([...comments, c]);
  }
  const withRemoved = (
    p: { path: string; line: number } | undefined,
  ): LineRef | undefined => (p ? { ...p, removed: false } : undefined);

  /** 入力欄の文。「見た」「次」は指摘にせず操作にする。入力欄を空にするなら true */
  function submit(text: string, andSend: boolean): boolean {
    const said = commandOf(text);
    if (said) {
      // 見た印を付けるだけ（付いているまとまりに言っても、外さない）
      if (said === 'seen') {
        if (!pos.seen.has(pos.current)) mark(false);
      } else go(step(pos, total()), false);
      return true;
    }
    if (text.trim()) addComment(text);
    else if (!andSend || !comments.length) return false;
    if (andSend) send();
    return true;
  }

  function send() {
    const c = deps.consult();
    // 渡している途中に、もう 1 つ渡さない（渡す文と、外す指摘がずれる）
    if (flow.state().phase.kind !== 'idle') return;
    if (!c || c.optionNumber === undefined || !comments.length) return;
    const typed = composeFixReply(c.optionNumber, comments);
    note = tooLong(typed) ? TOO_LONG_TEXT : undefined;
    if (note) return syncBand();
    sentText = typed;
    sentIds = new Set(comments.map((x) => x.id));
    void flow.submit(typed, c.target);
  }

  // 渡せなかった文（取り消した、古かった、読み取れなかった）は、flow が返答の下書きに戻す。指摘は一覧に残してあるので、二重にならないよう外す
  const stop = flow.subscribe((change) => {
    if (disposed) return;
    const key = deps.consult()?.target.key;
    if (change === 'draft' && sentText && key) {
      const draft = flow.draft(key);
      if (draft.startsWith(sentText)) {
        flow.setDraft(key, draft.slice(sentText.length).replace(/^\n/, ''));
        sentText = undefined;
        sentIds = new Set();
        // flow は下書きを変えても知らせないので、戻された文を先に写した返答の欄は、描き直して空にする
        deps.conversation.redraw();
      }
    }
    if (change === 'tick') return;
    syncBand();
  });

  // ---- 読み込み ----
  function failWith(text: string) {
    failure = text;
    diff = undefined;
  }

  function adopt(next: TicketDiff) {
    const first = !diff;
    const headMoved = !first && diff!.head !== next.head;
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
    if (!silent) drawHead();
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
    if (!result.ok) {
      // 背景の読み直しが失敗しても、見ているものは壊さない
      if (silent && diff) return void drawHead();
      const { kind, message } = result.error;
      failWith(
        kind === 'git_failed'
          ? `${ERROR_TEXT.git_failed}（${escapeHiddenChars(message)}）`
          : ERROR_TEXT[kind],
      );
      return drawAll();
    }
    if (
      diff &&
      diff.head === result.diff.head &&
      groupsKey(diff.groups) === groupsKey(result.diff.groups)
    ) {
      checked = silent ? undefined : UNCHANGED_TEXT;
      return drawHead();
    }
    adopt(result.diff);
    drawAll();
  }

  drawAll();
  void reload(true);

  return {
    root,
    reload,
    refresh: syncBand,
    answered() {
      sentText = undefined;
      // 渡した指摘だけを外す。渡している間に足した指摘は、まだ渡していない
      const kept = sentIds.size
        ? comments.filter((c) => !sentIds.has(c.id))
        : [];
      sentIds = new Set();
      update(kept);
      note = SENT_TEXT;
      syncBand();
    },
    dispose() {
      disposed = true;
      stop();
      boxes?.dispose();
    },
  };
}
