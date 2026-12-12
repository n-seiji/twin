import { describe, expect, it } from 'vitest';
import type { DiffFile, ReviewGroup } from '../src/shared/ticket-diff';
import {
  commandOf,
  firstUnseen,
  groupStats,
  groupsKey,
  placeFromText,
  step,
  toggleSeen,
  type ReviewPosition,
} from '../src/renderer/review-state';

const file = (
  path: string,
  lines: {
    old?: number;
    new?: number;
    kind?: 'added' | 'removed' | 'context';
  }[],
  extra: Partial<DiffFile> = {},
): DiffFile => ({
  oldPath: path,
  newPath: path,
  path,
  status: 'modified',
  binary: false,
  added: lines.filter((l) => l.kind === 'added').length,
  removed: lines.filter((l) => l.kind === 'removed').length,
  truncated: false,
  hunks: [
    {
      header: '@@ -1 +1 @@',
      oldStart: 1,
      oldCount: 1,
      newStart: 1,
      newCount: 1,
      lines: lines.map((l) => ({
        kind: l.kind ?? 'context',
        oldLine: l.old ?? null,
        newLine: l.new ?? null,
        text: 'x',
      })),
    },
  ],
  ...extra,
});

const at = (current: number, ...seen: number[]): ReviewPosition => ({
  current,
  seen: new Set(seen),
});

describe('まとまりの移動と見た印', () => {
  it('「見た」を付けると、まだ見ていない次のまとまりへ進む（最後なら先頭に戻って探す）', () => {
    expect(toggleSeen(at(0), 3)).toEqual(at(1, 0));
    expect(toggleSeen(at(2, 0), 3)).toEqual(at(1, 0, 2));
    expect(toggleSeen(at(1, 0, 2), 3)).toEqual(at(1, 0, 1, 2));
  });

  it('見ていないものが他に無ければ、その場に残る', () => {
    expect(toggleSeen(at(1, 0, 2), 3).current).toBe(1);
    expect(toggleSeen(at(0), 1)).toEqual(at(0, 0));
  });

  it('見た印を外すときは、動かない', () => {
    expect(toggleSeen(at(1, 1, 2), 3)).toEqual(at(1, 2));
  });

  it('「次」は印を付けずに 1 つ進み、最後では何もしない', () => {
    expect(step(at(0), 3)).toEqual(at(1));
    expect(step(at(2), 3)).toEqual(at(2));
  });

  it('開くときは、最初の見ていないまとまり。全部見ていれば先頭', () => {
    expect(firstUnseen(new Set([0, 1]), 3)).toBe(2);
    expect(firstUnseen(new Set([0, 1, 2]), 3)).toBe(0);
    expect(firstUnseen(new Set(), 0)).toBe(0);
  });
});

describe('まとまりの行数', () => {
  const files = [
    file('a.ts', [{ kind: 'added', new: 1 }]),
    file('b.ts', []),
  ].map((f, i) =>
    i === 0 ? { ...f, added: 5, removed: 2 } : { ...f, added: 1, removed: 0 },
  );
  it('ファイルの実数（切り詰めたあとでなく）を足し、パスが差分に無ければ数えない', () => {
    const g: ReviewGroup = {
      title: 't',
      summary: 's',
      files: ['a.ts', 'b.ts', 'zz.ts'],
    };
    expect(groupStats(g, files)).toEqual({ added: 6, removed: 2, files: 2 });
  });
});

describe('入力の「見た」「次」', () => {
  it('それだけを打ったとき、操作として読む（句点や「へ」を許す）', () => {
    expect(commandOf('見た')).toBe('seen');
    expect(commandOf(' みた。 ')).toBe('seen');
    expect(commandOf('次')).toBe('next');
    expect(commandOf('次へ！')).toBe('next');
  });
  it('指摘の中の言葉は操作にしない', () => {
    expect(commandOf('見たけれど、ここは直して')).toBeUndefined();
    expect(commandOf('次の行も同じ')).toBeUndefined();
    expect(commandOf('')).toBeUndefined();
  });
});

describe('言葉で指した場所', () => {
  const files = [
    file('src/main/resume.ts', [
      { kind: 'context', old: 40, new: 40 },
      { kind: 'added', new: 42 },
      { kind: 'removed', old: 43 },
    ]),
    file('src/a/index.ts', [{ kind: 'added', new: 5 }]),
    file('src/b/index.ts', [{ kind: 'added', new: 5 }]),
  ];
  it('「resume.ts の 42 行目」を、差分にあるその行に付ける', () => {
    expect(placeFromText(files, 'resume.ts の 42 行目、null を見て')).toEqual({
      path: 'src/main/resume.ts',
      line: 42,
    });
    expect(placeFromText(files, 'src/main/resume.ts の４２行')).toEqual({
      path: 'src/main/resume.ts',
      line: 42,
    });
  });
  it('ファイルが差分に無い、名前が 2 つに当たる、行が差分に無い、削除された行にだけある番号は、付けない', () => {
    expect(placeFromText(files, 'nothing.ts の 42 行目')).toBeUndefined();
    expect(placeFromText(files, 'index.ts の 5 行目')).toBeUndefined();
    expect(placeFromText(files, 'resume.ts の 99 行目')).toBeUndefined();
    expect(placeFromText(files, 'resume.ts の 43 行目')).toBeUndefined();
    expect(placeFromText(files, '全体として直して')).toBeUndefined();
  });
  it('ディレクトリ付きの名前は、それで 1 つに絞れる', () => {
    expect(placeFromText(files, 'a/index.ts の 5 行目')).toEqual({
      path: 'src/a/index.ts',
      line: 5,
    });
  });
});

describe('まとまりの分け方の見分け', () => {
  const a: ReviewGroup = { title: 'A', summary: 's', files: ['x.ts', 'y.ts'] };
  it('題とファイルの並びが同じなら同じ。要約だけの違いは同じ分け方', () => {
    expect(groupsKey([a])).toBe(groupsKey([{ ...a, summary: '別の文' }]));
  });
  it('題・ファイル・まとまりの数が違えば違う', () => {
    expect(groupsKey([a])).not.toBe(groupsKey([{ ...a, title: 'B' }]));
    expect(groupsKey([a])).not.toBe(groupsKey([{ ...a, files: ['x.ts'] }]));
    expect(groupsKey([a])).not.toBe(groupsKey([a, a]));
  });
  it('題とパスの区切りに使われがちな文字を、題やパスに入れても取り違えない', () => {
    const one: ReviewGroup = { title: 'A\nb', summary: '', files: ['c'] };
    const two: ReviewGroup = { title: 'A', summary: '', files: ['b', 'c'] };
    expect(groupsKey([one])).not.toBe(groupsKey([two]));
    const x: ReviewGroup = { title: 'A', summary: '', files: ['b'] };
    const y: ReviewGroup = { title: 'B', summary: '', files: ['c'] };
    expect(groupsKey([x, y])).not.toBe(
      groupsKey([{ title: 'A', summary: '', files: ['b', '\0B\nc'] }]),
    );
  });
  it('同じ分け方を、そのまま比べられる（衝突しうるハッシュにしない）', () => {
    expect(JSON.parse(groupsKey([a]))).toEqual([['A', ['x.ts', 'y.ts']]]);
  });
});
