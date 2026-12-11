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

/** 並べる順。未設定は最後。優先度の画面と路線図が同じ順を使う */
export const QUADRANT_ORDER: readonly (Quadrant | 'unset')[] = [
  'both',
  'important',
  'urgent',
  'neither',
  'unset',
];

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

export const QUADRANT_LABEL: Record<Quadrant | 'unset', string> = {
  both: '急ぎ・大事',
  important: '大事',
  urgent: '急ぎ',
  neither: 'どちらでもない',
  unset: '未設定',
};

export const priorityRank = (
  p: Pick<TicketPriority, 'urgent' | 'important'> | undefined,
): number => QUADRANT_ORDER.indexOf(p ? quadrantOf(p) : 'unset');

/** 急ぎ・大事 → 大事 → 急ぎ → どちらでもない → 未設定。並べ替えに使う比較（同じ順位は 0 で、安定な sort が元の順を保つ） */
export const byPriority = (
  a: { priority?: TicketPriority },
  b: { priority?: TicketPriority },
): number => priorityRank(a.priority) - priorityRank(b.priority);

/** 路線図を優先度で組に分けるときの 4 象限と、まだ付いていないもの。各組の中は、渡された順のまま */
export function groupByQuadrant<T extends { priority?: TicketPriority }>(
  tickets: readonly T[],
): Record<Quadrant | 'unset', T[]> {
  const groups: Record<Quadrant | 'unset', T[]> = {
    both: [],
    important: [],
    urgent: [],
    neither: [],
    unset: [],
  };
  for (const t of tickets)
    groups[t.priority ? quadrantOf(t.priority) : 'unset'].push(t);
  return groups;
}

/** 「急ぎ・大事」のような、いまの象限の呼び名。未設定は「未設定」 */
export const quadrantLabel = (p: TicketPriority | undefined): string =>
  QUADRANT_LABEL[p ? quadrantOf(p) : 'unset'];

/** 押した方だけ反転した、次の急ぎ・大事。もう一方は、渡された値のまま */
export const flipPriority = (
  current: Pick<TicketPriority, 'urgent' | 'important'>,
  key: 'urgent' | 'important',
): Pick<TicketPriority, 'urgent' | 'important'> => ({
  urgent: key === 'urgent' ? !current.urgent : current.urgent,
  important: key === 'important' ? !current.important : current.important,
});

/** 一覧の該当チケットに、記録した優先度を当てた新しい配列（一覧を読み直さずに画面を揃える） */
export const withPriority = <
  T extends { id: string; priority?: TicketPriority },
>(
  tickets: readonly T[],
  id: string,
  priority: TicketPriority,
): T[] => tickets.map((t) => (t.id === id ? { ...t, priority } : t));
