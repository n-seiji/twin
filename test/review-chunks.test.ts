import { describe, expect, it } from 'vitest';
import type { DiffFile } from '../src/shared/ticket-diff';
import {
  CHUNK_ROWS,
  ROW_PX,
  chunkRanges,
  placeholderHeight,
  rowCount,
} from '../src/renderer/review-chunks';

const fileOf = (hunkLines: number[]): DiffFile => ({
  oldPath: 'a',
  newPath: 'a',
  path: 'a',
  status: 'modified',
  binary: false,
  added: 0,
  removed: 0,
  truncated: false,
  hunks: hunkLines.map((n) => ({
    header: '@@',
    oldStart: 1,
    oldCount: n,
    newStart: 1,
    newCount: n,
    lines: Array.from({ length: n }, () => ({
      kind: 'context' as const,
      oldLine: 1,
      newLine: 1,
      text: '',
    })),
  })),
});

describe('大きな差分を、固まらずに描くための数え方', () => {
  it('行数は、hunk の区切りの行と本文の行の合計', () => {
    expect(rowCount(fileOf([3, 2]))).toBe(7);
    expect(rowCount(fileOf([]))).toBe(0);
  });

  it('切り詰めた行の後ろに断りの行が入るので、その分も数える（数えないと、最後の行が描かれない）', () => {
    const f = fileOf([3]);
    f.hunks[0]!.lines[1]!.clipped = true;
    expect(rowCount(f)).toBe(5);
  });

  it('1 回に作る行数で区切る。端数は最後の 1 回にまとめ、0 行なら区切りは無い', () => {
    expect(chunkRanges(0, 100)).toEqual([]);
    expect(chunkRanges(250, 100)).toEqual([
      [0, 100],
      [100, 200],
      [200, 250],
    ]);
    expect(chunkRanges(100, 100)).toEqual([[0, 100]]);
  });

  it('2000 行のファイルでも、1 回に作る行数は上限を超えない', () => {
    const ranges = chunkRanges(2000 + 1, CHUNK_ROWS);
    expect(Math.max(...ranges.map(([a, b]) => b - a))).toBeLessThanOrEqual(
      CHUNK_ROWS,
    );
    expect(ranges.at(-1)![1]).toBe(2001);
  });

  it('作る前の場所取りは、1 行の高さ × 行数（スクロールの長さが、作るにつれて跳ばないように）', () => {
    expect(placeholderHeight(10)).toBe(10 * ROW_PX);
  });
});
