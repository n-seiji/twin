/**
 * チケットの優先度（急ぎ × 大事の 4 象限）。Electron にも core にも依存しない。
 * 画面と core が、同じ象限の分け方と並べ方を使う
 */

export interface TicketPriority {
  urgent: boolean;
  important: boolean;
  /** 判断の理由を 1 行で。本人が付けたときは空 */
  reason: string;
  /** 付けた人。本人（owner）が付けたものは、分身が後から書き換えない */
  by: 'twin' | 'owner';
  at: string;
}

export type Quadrant = 'both' | 'important' | 'urgent' | 'neither';

/** 並べる順（小さいほど先）。未設定は最後 */
const RANK: Record<Quadrant | 'unset', number> = {
  both: 0,
  important: 1,
  urgent: 2,
  neither: 3,
  unset: 4,
};

export const quadrantOf = (
  p: Pick<TicketPriority, 'urgent' | 'important'>,
): Quadrant =>
  p.urgent && p.important
    ? 'both'
    : p.important
      ? 'important'
      : p.urgent
        ? 'urgent'
        : 'neither';

export const QUADRANT_LABEL: Record<Quadrant, string> = {
  both: '急ぎ・大事',
  important: '大事',
  urgent: '急ぎ',
  neither: 'どちらでもない',
};

export const priorityRank = (
  p: Pick<TicketPriority, 'urgent' | 'important'> | undefined,
): number => RANK[p ? quadrantOf(p) : 'unset'];

/** 急ぎ・大事 → 大事 → 急ぎ → どちらでもない → 未設定。並べ替えに使う比較（同じ順位は 0 で、安定な sort が元の順を保つ） */
export const byPriority = (
  a: { priority?: TicketPriority },
  b: { priority?: TicketPriority },
): number => priorityRank(a.priority) - priorityRank(b.priority);
