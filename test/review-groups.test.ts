import { describe, expect, it } from 'vitest';
import {
  OTHER_GROUP_TITLE,
  REVIEW_GROUP_LIMITS,
  parseReviewGroups,
  reconcileReviewGroups,
} from '../src/core/review-groups';
import type { DiffFile } from '../src/shared/ticket-diff';

const file = (path: string, oldPath: string | null = path): DiffFile => ({
  oldPath,
  newPath: path,
  path,
  status: oldPath === path ? 'modified' : 'renamed',
  binary: false,
  added: 1,
  removed: 0,
  hunks: [],
  truncated: false,
});

describe('parseReviewGroups（レビュアーの文は外から来るデータ。壊れていても落とさず、形に直す）', () => {
  it('正しい形はそのまま通す', () => {
    expect(
      parseReviewGroups([
        { title: '認証', summary: '入口を守る。', files: ['a.ts', 'b.ts'] },
      ]),
    ).toEqual([
      { title: '認証', summary: '入口を守る。', files: ['a.ts', 'b.ts'] },
    ]);
  });

  it('配列でなければ空', () => {
    expect(parseReviewGroups(undefined)).toEqual([]);
    expect(parseReviewGroups('x')).toEqual([]);
    expect(parseReviewGroups({ title: 'a' })).toEqual([]);
  });

  it('壊れた要素だけを落とし、残りは使う', () => {
    const r = parseReviewGroups([
      null,
      'x',
      { title: '', summary: 's', files: ['a'] },
      { title: 't', summary: 's', files: [] },
      { title: 't', summary: 's', files: 'a' },
      { title: 'ok', summary: 's', files: ['a', 1, '', null, 'b'] },
    ]);
    expect(r).toEqual([{ title: 'ok', summary: 's', files: ['a', 'b'] }]);
  });

  it('summary が無い・文字列でないときは空の summary で残す', () => {
    expect(parseReviewGroups([{ title: 't', files: ['a'] }])).toEqual([
      { title: 't', summary: '', files: ['a'] },
    ]);
  });

  it('長さ・件数の上限で切り詰める（失敗にしない）', () => {
    const L = REVIEW_GROUP_LIMITS;
    const r = parseReviewGroups(
      Array.from({ length: L.maxGroups + 5 }, (_, i) => ({
        title: 't'.repeat(L.titleChars + 10) + i,
        summary: 's'.repeat(L.summaryChars + 10),
        files: Array.from(
          { length: L.maxFilesPerGroup + 3 },
          (_, j) => `f${i}-${j}`,
        ),
      })),
    );
    expect(r).toHaveLength(L.maxGroups);
    expect(r[0]!.title.length).toBeLessThanOrEqual(L.titleChars);
    expect(r[0]!.summary.length).toBeLessThanOrEqual(L.summaryChars);
    expect(r[0]!.files).toHaveLength(L.maxFilesPerGroup);
  });

  it('長すぎるパスは落とす。同じグループ内の重複は 1 つにする。前後の空白と ./ は外す', () => {
    const r = parseReviewGroups([
      {
        title: ' t ',
        summary: ' s ',
        files: [
          'a'.repeat(REVIEW_GROUP_LIMITS.pathChars + 1),
          './x',
          'x',
          ' y ',
        ],
      },
    ]);
    expect(r).toEqual([{ title: 't', summary: 's', files: ['x', 'y'] }]);
  });
});

describe('reconcileReviewGroups（実際の差分と突き合わせる）', () => {
  it('同じパスの変更が 2 つ渡されても、「そのほか」には 1 回だけ入れる', () => {
    const r = reconcileReviewGroups([], [file('a.ts'), file('a.ts')]);
    expect(r).toEqual([
      expect.objectContaining({ title: OTHER_GROUP_TITLE, files: ['a.ts'] }),
    ]);
  });

  const files = [file('a.ts'), file('b.ts'), file('c.ts')];

  it('差分にないファイルを落とし、中身が空になったグループも落とす', () => {
    const r = reconcileReviewGroups(
      [
        { title: 'g1', summary: 's', files: ['a.ts', 'ghost.ts'] },
        { title: 'g2', summary: 's', files: ['ghost2.ts'] },
        { title: 'g3', summary: 's', files: ['b.ts', 'c.ts'] },
      ],
      files,
    );
    expect(r).toEqual([
      { title: 'g1', summary: 's', files: ['a.ts'] },
      { title: 'g3', summary: 's', files: ['b.ts', 'c.ts'] },
    ]);
  });

  it('どのグループにもない変更ファイルは、最後の「そのほか」に入る', () => {
    const r = reconcileReviewGroups(
      [{ title: 'g1', summary: 's', files: ['a.ts'] }],
      files,
    );
    expect(r.map((g) => g.title)).toEqual(['g1', OTHER_GROUP_TITLE]);
    expect(r[1]!.files).toEqual(['b.ts', 'c.ts']);
  });

  it('全部のファイルが入っていれば「そのほか」は作らない', () => {
    const r = reconcileReviewGroups(
      [{ title: 'g1', summary: 's', files: ['a.ts', 'b.ts', 'c.ts'] }],
      files,
    );
    expect(r.map((g) => g.title)).toEqual(['g1']);
  });

  it('複数のグループに書かれたファイルは、最初のグループだけに残す', () => {
    const r = reconcileReviewGroups(
      [
        { title: 'g1', summary: 's', files: ['a.ts', 'b.ts'] },
        { title: 'g2', summary: 's', files: ['b.ts', 'c.ts'] },
      ],
      files,
    );
    expect(r).toEqual([
      { title: 'g1', summary: 's', files: ['a.ts', 'b.ts'] },
      { title: 'g2', summary: 's', files: ['c.ts'] },
    ]);
  });

  it('名前を変えたファイルは、旧パスで書かれていても新パスに結ぶ', () => {
    const r = reconcileReviewGroups(
      [{ title: 'g', summary: 's', files: ['old.ts'] }],
      [file('new.ts', 'old.ts')],
    );
    expect(r).toEqual([{ title: 'g', summary: 's', files: ['new.ts'] }]);
  });

  it('グループが無ければ、全ファイルが「そのほか」。差分が無ければ空', () => {
    expect(reconcileReviewGroups([], files)[0]).toMatchObject({
      title: OTHER_GROUP_TITLE,
      files: ['a.ts', 'b.ts', 'c.ts'],
    });
    expect(
      reconcileReviewGroups([{ title: 'g', summary: 's', files: ['a'] }], []),
    ).toEqual([]);
  });
});
