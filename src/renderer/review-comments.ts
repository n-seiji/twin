import type { DiffFile } from '../shared/ticket-diff';
import type { LineRef } from './review-diff';
import type { ReviewComment } from './review-send';
import { placeFromText } from './review-state';
import { loadPending, savePending, type KeyValueStore } from './review-store';

/**
 * 「PR を見る」画面の、渡していない指摘の一覧（DOM に依存しない）。変えるたびに、チケットごとに覚える。
 * どの指摘を一覧から外すかは、渡した文が決める（review-send.ts の sentComments）。ここは、言われた指摘を外すだけ
 */

export interface Comments {
  list(): readonly ReviewComment[];
  /** 選んだ行、無ければ文の中で言葉で指した行（差分の行に確かに当たるときだけ）、無ければ PR 全体への指摘 */
  add(text: string, selected: LineRef | undefined, diff: DiffRef): void;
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
  changed: () => void,
  nextId: () => string,
): Comments {
  let comments = loadPending(store, ticketId);
  const set = (next: ReviewComment[]) => {
    comments = next;
    savePending(store, ticketId, comments);
    changed();
  };
  return {
    list: () => comments,
    add(text, selected, diff) {
      const placed =
        selected ??
        (() => {
          const p = placeFromText(diff.files, text);
          return p ? { ...p, removed: false } : undefined;
        })();
      set([
        ...comments,
        {
          id: nextId(),
          text: text.trim(),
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
    },
    remove: (id) => set(comments.filter((c) => c.id !== id)),
    drop: (ids) => set(comments.filter((c) => !ids.includes(c.id))),
  };
}
