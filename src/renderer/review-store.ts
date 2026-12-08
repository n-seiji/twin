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
  } catch {
    // 覚えられなくても、画面は動く（開き直したときに戻らないだけ）
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function saveSeen(
  store: KeyValueStore,
  ticket: string,
  head: string,
  seen: ReadonlySet<number>,
): void {
  write(store, SEEN + ticket, { head, seen: [...seen] });
}

/**
 * 見た印。覚えていたコミットと違えば、印は無く、updated（前に見たときから更新された）。
 * 新しいコミットは、ここで覚え直す（「更新された」と言うのは、そのあと最初に開いたときの 1 回だけ）
 */
export function loadSeen(
  store: KeyValueStore,
  ticket: string,
  head: string,
  total: number,
): { seen: Set<number>; updated: boolean } {
  const v = read(store, SEEN + ticket);
  if (!isRecord(v) || typeof v.head !== 'string' || !Array.isArray(v.seen))
    return { seen: new Set(), updated: false };
  if (v.head !== head) {
    saveSeen(store, ticket, head, new Set());
    return { seen: new Set(), updated: true };
  }
  const seen = new Set(
    v.seen.filter(
      (n): n is number => Number.isInteger(n) && n >= 0 && n < total,
    ),
  );
  return { seen, updated: false };
}

function validComment(v: unknown): ReviewComment | undefined {
  if (!isRecord(v)) return undefined;
  const { id, text, head, path, line, removed } = v;
  if (typeof id !== 'string' || typeof head !== 'string') return undefined;
  if (typeof text !== 'string' || !text.trim() || text.length > TEXT_MAX)
    return undefined;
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
  return v
    .map(validComment)
    .filter((c): c is ReviewComment => c !== undefined)
    .slice(0, PENDING_MAX);
}

export function savePending(
  store: KeyValueStore,
  ticket: string,
  comments: readonly ReviewComment[],
): void {
  write(store, PENDING + ticket, comments.length ? comments : undefined);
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
    ? composeFixReply(option.number, comments)
    : undefined;
}
