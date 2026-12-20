import type { DiffFile } from '../shared/ticket-diff';

/** 大きな差分を固まらずに描くための数え方（DOM に依存しない） */

/** 1 回（1 フレーム）に作る行数。2000 行のファイルでも、1 フレームを長く塞がない */
export const CHUNK_ROWS = 100;
/** 差分の 1 行の高さ（px）。CSS の .rv-row と同じ。作る前の場所取りに使う */
export const ROW_PX = 20;

/** 差分の行（hunk の区切りの行と、切り詰めた行の直後の「切っています」の行を含む） */
export const rowCount = (file: DiffFile): number =>
  file.hunks.reduce(
    (n, h) => n + 1 + h.lines.length + h.lines.filter((l) => l.clipped).length,
    0,
  );

/** 0..total を size ごとの [from, to) に区切る */
export function chunkRanges(total: number, size: number): [number, number][] {
  const out: [number, number][] = [];
  for (let from = 0; from < total; from += size)
    out.push([from, Math.min(from + size, total)]);
  return out;
}

export const placeholderHeight = (rows: number): number => rows * ROW_PX;
