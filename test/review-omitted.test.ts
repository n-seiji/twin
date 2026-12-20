import { describe, expect, it } from 'vitest';
import { DEFAULT_DIFF_LIMITS } from '../src/core/diff-parse';
import type { DiffFile, TicketDiff } from '../src/shared/ticket-diff';
import {
  LINE_CLIP_CHARS,
  allSeenText,
  countText,
  omitted,
  totals,
} from '../src/renderer/review-omitted';

const file = (over: Partial<DiffFile> = {}): DiffFile => ({
  oldPath: 'a.ts',
  newPath: 'a.ts',
  path: 'a.ts',
  status: 'modified',
  binary: false,
  added: 3,
  removed: 1,
  truncated: false,
  hunks: [
    {
      header: '@@',
      oldStart: 1,
      oldCount: 1,
      newStart: 1,
      newCount: 1,
      lines: [{ kind: 'added', oldLine: null, newLine: 1, text: 'x' }],
    },
  ],
  ...over,
});

const diff = (files: DiffFile[], truncated = false): TicketDiff => ({
  base: 'main',
  branch: 'b',
  head: 'h',
  files,
  groups: [],
  truncated,
});

const BASE = '全部のまとまりを見ました。承認の操作はありません。';

describe('出せなかった分の数え方', () => {
  it('切る長さは、core が切る長さと同じ', () => {
    expect(LINE_CLIP_CHARS).toBe(DEFAULT_DIFF_LIMITS.maxLineChars);
  });

  it('全部出せていれば、何も言わない', () => {
    const o = omitted(diff([file()]));
    expect(o.any).toBe(false);
    expect(allSeenText(o, BASE, true)).toBe(BASE);
  });

  it('バイナリ、途中までのファイル、切った行を、それぞれ数える', () => {
    const clipped = file({
      truncated: true,
      hunks: [
        {
          header: '@@',
          oldStart: 1,
          oldCount: 1,
          newStart: 1,
          newCount: 1,
          lines: [
            {
              kind: 'added',
              oldLine: null,
              newLine: 1,
              text: 'x',
              clipped: true,
            },
            {
              kind: 'added',
              oldLine: null,
              newLine: 2,
              text: 'y',
              clipped: true,
            },
          ],
        },
      ],
    });
    const o = omitted(
      diff([
        file({ binary: true, hunks: [] }),
        file({ truncated: true }),
        clipped,
      ]),
    );
    expect(o).toMatchObject({
      binaryFiles: 1,
      cutFiles: 2,
      clippedLines: 2,
      any: true,
    });
  });

  it('全部のまとまりを見た、とは言い切らず、出せなかった数と、PR で全体を見られることを言う', () => {
    const o = omitted(diff([file({ binary: true, hunks: [] })]));
    const text = allSeenText(o, BASE, true);
    expect(text).toContain('すべての変更を表示できてはいません');
    expect(text).toContain('バイナリ 1 ファイル');
    expect(text).toContain('GitHub の PR で見られます');
    expect(text.endsWith('承認の操作はありません。')).toBe(true);
  });

  it('PR がまだ無ければ、PR で見られるとは言わない', () => {
    const o = omitted(diff([file({ binary: true, hunks: [] })]));
    expect(allSeenText(o, BASE, false)).not.toContain('GitHub');
  });

  it('全体の上限で省いたときは、数えきれない分があると言う（数が無くても、省いたと言う）', () => {
    const o = omitted(diff([file()], true));
    expect(allSeenText(o, BASE, true)).toContain('差分が大きいため省いたもの');
    const withCut = omitted(diff([file({ truncated: true })], true));
    expect(allSeenText(withCut, BASE, true)).toContain('ほかにも省いたもの');
  });
});

describe('見出しの合計', () => {
  it('省いた分があるときは、どの数も「以上」', () => {
    const t = totals(diff([file(), file({ path: 'b.ts' })], true));
    expect(t).toEqual({ added: 6, removed: 2, files: 2, atLeast: true });
    expect(countText(t.files, ' ファイル', t.atLeast)).toBe('2 ファイル以上');
    expect(countText(t.added, '', false)).toBe('6');
  });
});
