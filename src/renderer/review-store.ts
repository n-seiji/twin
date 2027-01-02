import { composeFixReply, fixOption, type ReviewComment } from './review-send';
import type { Escalation } from '../shared/escalation';

/**
 * 「PR を見る」画面が覚えるもの（localStorage。覚えられなくても画面は動く）。
 * 見た印は、チケットと、変更の先頭のコミットごと。コミットが変われば（分身が直した）、印は付け直し。
 * 渡せなかった指摘は、チケットごと。コミットが変わっても残す（直している最中に、マージの確認が出るのが、渡せる場面なので）。
 * 読み戻した値は、境界で確かめる
 */

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const SEEN = 'twin.review.seen.';
const PENDING = 'twin.review.pending.';
const PENDING_MAX = 50;
const TEXT_MAX = 5000;

function read(store: KeyValueStore, key: string): unknown {
  try {
    const raw = store.getItem(key);
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function write(store: KeyValueStore, key: string, value: unknown | undefined) {
  try {
    if (value === undefined) store.removeItem(key);
    else store.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function saveSeen(
  store: KeyValueStore,
  ticket: string,
  head: string,
  groups: string,
  seen: ReadonlySet<number>,
): void {
  write(store, SEEN + ticket, { head, groups, seen: [...seen] });
}

/**
 * 見た印。覚えていたコミットと違えば（分身が直した）、まとまりの分け方と違えば（同じコミットでも、レビューのあとで分け方が変わる。
 * 印は番号なので、別のまとまりを指してしまう）、印は無く、changed がその理由。
 * いまの状態は、ここで覚え直す（「更新された」と言うのは、そのあと最初に開いたときの 1 回だけ）。初めて開いたときも、いまの状態を覚える
 */
export function loadSeen(
  store: KeyValueStore,
  ticket: string,
  head: string,
  groups: string,
  total: number,
): { seen: Set<number>; changed: 'head' | 'groups' | undefined } {
  const v = read(store, SEEN + ticket);
  const known =
    isRecord(v) &&
    typeof v.head === 'string' &&
    typeof v.groups === 'string' &&
    Array.isArray(v.seen);
  if (!known) {
    saveSeen(store, ticket, head, groups, new Set());
    return { seen: new Set(), changed: undefined };
  }
  const changed =
    v.head !== head ? 'head' : v.groups !== groups ? 'groups' : undefined;
  if (changed) {
    saveSeen(store, ticket, head, groups, new Set());
    return { seen: new Set(), changed };
  }
  const seen = new Set(
    (v.seen as unknown[]).filter(
      (n): n is number =>
        Number.isInteger(n) && (n as number) >= 0 && (n as number) < total,
    ),
  );
  return { seen, changed: undefined };
}

/** 最後に見た変更の先頭のコミット（まだ開いていなければ undefined）。画面の外で指摘を文にするとき、前の版の指摘かの比べに使う */
export function lastHead(
  store: KeyValueStore,
  ticket: string,
): string | undefined {
  const v = read(store, SEEN + ticket);
  return isRecord(v) && typeof v.head === 'string' ? v.head : undefined;
}

export function pendingError(text: string, count: number): string | undefined {
  if (!text.trim()) return '指摘の内容を入力してください';
  if (text.length > TEXT_MAX)
    return `指摘は1件${TEXT_MAX}字までです。文を短くしてください`;
  if (count >= PENDING_MAX)
    return `未送信の指摘は${PENDING_MAX}件までです。不要な指摘を消してから加えてください`;
  return undefined;
}

function validComment(v: unknown, count: number): ReviewComment | undefined {
  if (!isRecord(v)) return undefined;
  const { id, text, head, path, line, removed } = v;
  if (typeof id !== 'string' || typeof head !== 'string') return undefined;
  if (typeof text !== 'string' || pendingError(text, count)) return undefined;
  const placed = path !== undefined || line !== undefined;
  if (placed && (typeof path !== 'string' || !Number.isInteger(line)))
    return undefined;
  return {
    id,
    text,
    head,
    ...(placed
      ? {
          path: path as string,
          line: line as number,
          ...(removed === true ? { removed: true } : {}),
        }
      : {}),
  };
}

export function loadPending(
  store: KeyValueStore,
  ticket: string,
): ReviewComment[] {
  const v = read(store, PENDING + ticket);
  if (!Array.isArray(v)) return [];
  const comments: ReviewComment[] = [];
  for (const value of v) {
    const comment = validComment(value, comments.length);
    if (comment) comments.push(comment);
  }
  return comments;
}

export function savePending(
  store: KeyValueStore,
  ticket: string,
  comments: readonly ReviewComment[],
): boolean {
  return write(store, PENDING + ticket, comments.length ? comments : undefined);
}

/** 相談が来たとき、返答の下書きに入れる文。渡せなかった指摘があり、その相談に渡せる選択肢があるときだけ */
export function pendingReply(
  store: KeyValueStore,
  ticket: string,
  options: readonly Escalation['options'][number][],
  reason: string | undefined,
): string | undefined {
  const comments = loadPending(store, ticket);
  const option = fixOption(options, reason);
  return comments.length && option
    ? composeFixReply(option.number, comments, lastHead(store, ticket))
    : undefined;
}
