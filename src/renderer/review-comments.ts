import type { DiffFile } from '../shared/ticket-diff';
import type { LineRef } from './review-diff';
import type { ReviewComment } from './review-send';
import { placeFromText } from './review-state';
import {
  loadPending,
  pendingError,
  savePending,
  type KeyValueStore,
} from './review-store';

/**
 * 「PR を見る」画面の、渡していない指摘の一覧（DOM に依存しない）。変えるたびに、チケットごとに覚える。
 * どの指摘を一覧から外すかは、渡した文が決める（review-send.ts の sentComments）。ここは、言われた指摘を外すだけ
 */

export interface Comments {
  list(): readonly ReviewComment[];
  /**
   * 選んだ行、無ければ文の中で言葉で指した行（差分の行に確かに当たるときだけ）、無ければ PR 全体への指摘。
   * selected が null なら、本人が PR 全体を選んだので、文の中の行は見ない
   */
  add(
    text: string,
    selected: LineRef | null | undefined,
    diff: DiffRef,
  ): string | undefined;
  remove(id: string): void;
  /** 渡し終えた指摘を外す（渡している間に足した指摘は残る） */
  drop(ids: readonly string[]): void;
}

/** 指摘を付ける先の差分（先頭のコミットと、行を探すファイル） */
export interface DiffRef {
  head: string;
  files: readonly DiffFile[];
}

export function createComments(
  store: KeyValueStore,
  ticketId: string,
  changed: (saved: boolean) => void,
  nextId: () => string,
): Comments {
  let comments = loadPending(store, ticketId);
  const set = (next: ReviewComment[]) => {
    comments = next;
    changed(savePending(store, ticketId, comments));
  };
  return {
    list: () => comments,
    add(text, selected, diff) {
      const body = text.trim();
      const error = pendingError(body, comments.length);
      if (error) return error;
      const placed =
        selected === undefined
          ? (() => {
              const p = placeFromText(diff.files, text);
              return p ? { ...p, removed: false } : undefined;
            })()
          : selected;
      set([
        ...comments,
        {
          id: nextId(),
          text: body,
          head: diff.head,
          ...(placed
            ? {
                path: placed.path,
                line: placed.line,
                ...(placed.removed ? { removed: true } : {}),
              }
            : {}),
        },
      ]);
      return undefined;
    },
    remove: (id) => set(comments.filter((c) => c.id !== id)),
    drop: (ids) => set(comments.filter((c) => !ids.includes(c.id))),
  };
}
