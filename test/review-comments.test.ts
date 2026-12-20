import { describe, expect, it, vi } from 'vitest';
import type { DiffFile } from '../src/shared/ticket-diff';
import { createComments } from '../src/renderer/review-comments';
import { loadPending } from '../src/renderer/review-store';

const memory = () => {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
};

const file: DiffFile = {
  oldPath: 'src/resume.ts',
  newPath: 'src/resume.ts',
  path: 'src/resume.ts',
  status: 'modified',
  binary: false,
  added: 1,
  removed: 0,
  truncated: false,
  hunks: [
    {
      header: '@@',
      oldStart: 1,
      oldCount: 1,
      newStart: 42,
      newCount: 1,
      lines: [{ kind: 'added', oldLine: null, newLine: 42, text: 'x' }],
    },
  ],
};
const diff = { head: 'h1', files: [file] };

function setup() {
  const store = memory();
  const changed = vi.fn();
  let n = 0;
  const comments = createComments(store, 'me/app#1', changed, () => `id${n++}`);
  return { store, changed, comments };
}

describe('渡していない指摘の一覧', () => {
  it('足した指摘は、先頭のコミットを付けて覚える。選んだ行があればその行、無ければ文の中で指した行、無ければ PR 全体', () => {
    const { store, comments, changed } = setup();
    comments.add(
      '  null を見て ',
      { path: 'a.ts', line: 3, removed: true },
      diff,
    );
    comments.add('resume.ts の 42 行目、遅い', undefined, diff);
    comments.add('全体として、足りない', undefined, diff);
    expect(comments.list()).toEqual([
      {
        id: 'id0',
        text: 'null を見て',
        head: 'h1',
        path: 'a.ts',
        line: 3,
        removed: true,
      },
      {
        id: 'id1',
        text: 'resume.ts の 42 行目、遅い',
        head: 'h1',
        path: 'src/resume.ts',
        line: 42,
      },
      { id: 'id2', text: '全体として、足りない', head: 'h1' },
    ]);
    expect(loadPending(store, 'me/app#1')).toEqual(comments.list());
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it('消す（1 つ）と、渡し終えた分を外す（指定した指摘だけ。ほかは残る）', () => {
    const { store, comments } = setup();
    for (const t of ['a', 'b', 'c']) comments.add(t, undefined, diff);
    comments.remove('id0');
    expect(comments.list().map((c) => c.id)).toEqual(['id1', 'id2']);
    comments.drop(['id2', 'idなし']);
    expect(comments.list().map((c) => c.id)).toEqual(['id1']);
    expect(loadPending(store, 'me/app#1').map((c) => c.id)).toEqual(['id1']);
  });

  it('開き直したとき、覚えていた指摘から始まる', () => {
    const { store, comments } = setup();
    comments.add('残る', undefined, diff);
    const again = createComments(
      store,
      'me/app#1',
      () => undefined,
      () => 'x',
    );
    expect(again.list().map((c) => c.text)).toEqual(['残る']);
  });
});
