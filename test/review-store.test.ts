import { describe, expect, it } from 'vitest';
import {
  loadPending,
  loadSeen,
  pendingReply,
  saveSeen,
  savePending,
  type KeyValueStore,
} from '../src/renderer/review-store';
import type { ReviewComment } from '../src/renderer/review-send';

const memory = (): KeyValueStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
};
const broken: KeyValueStore = {
  getItem: () => {
    throw new Error('blocked');
  },
  setItem: () => {
    throw new Error('blocked');
  },
  removeItem: () => {
    throw new Error('blocked');
  },
};
const T = 'me/app#1';
const c = (over: Partial<ReviewComment> = {}): ReviewComment => ({
  id: 'c1',
  text: '直して',
  head: 'h1',
  ...over,
});

describe('見た印は、チケットと変更の先頭のコミットごとに覚える', () => {
  const G = 'g1';

  it('同じコミットで、まとまりの分け方も同じなら、覚えた印を返す', () => {
    const s = memory();
    saveSeen(s, T, 'h1', G, new Set([0, 2]));
    expect(loadSeen(s, T, 'h1', G, 3)).toEqual({
      seen: new Set([0, 2]),
      changed: undefined,
    });
  });

  it('コミットが変わったら、印は消え、「コミットが更新された」と言える。そのあとの開き直しでは言わない', () => {
    const s = memory();
    saveSeen(s, T, 'h1', G, new Set([0]));
    expect(loadSeen(s, T, 'h2', G, 3)).toEqual({
      seen: new Set(),
      changed: 'head',
    });
    expect(loadSeen(s, T, 'h2', G, 3)).toEqual({
      seen: new Set(),
      changed: undefined,
    });
  });

  it('同じコミットでも、まとまりの分け方が変わったら（レビューのあと）、番号の印は別のまとまりを指すので消す', () => {
    const s = memory();
    saveSeen(s, T, 'h1', 'only-other', new Set([0]));
    expect(loadSeen(s, T, 'h1', 'reviewed', 3)).toEqual({
      seen: new Set(),
      changed: 'groups',
    });
  });

  it('別のチケットの印は混ざらない。初めてなら、更新とは言わず、あとで言えるよう、いまのコミットを覚える', () => {
    const s = memory();
    saveSeen(s, T, 'h1', G, new Set([0]));
    expect(loadSeen(s, 'me/app#2', 'h1', G, 3)).toEqual({
      seen: new Set(),
      changed: undefined,
    });
    expect(loadSeen(s, 'me/app#2', 'h2', G, 3).changed).toBe('head');
  });

  it('読み戻した値は確かめる: 壊れた JSON、形の違う値、まとまりの数を超える番号は捨てる', () => {
    const s = memory();
    s.setItem(`twin.review.seen.${T}`, '{broken');
    expect(loadSeen(s, T, 'h1', G, 3).seen).toEqual(new Set());
    s.setItem(
      `twin.review.seen.${T}`,
      JSON.stringify({ head: 'h1', groups: G, seen: [0, 1.5, -1, 9, 'x', 2] }),
    );
    expect(loadSeen(s, T, 'h1', G, 3).seen).toEqual(new Set([0, 2]));
    s.setItem(`twin.review.seen.${T}`, JSON.stringify([1, 2]));
    expect(loadSeen(s, T, 'h1', G, 3).seen).toEqual(new Set());
  });

  it('覚えられない環境でも、例外にしない', () => {
    expect(loadSeen(broken, T, 'h1', G, 3)).toEqual({
      seen: new Set(),
      changed: undefined,
    });
    expect(() => saveSeen(broken, T, 'h1', G, new Set([0]))).not.toThrow();
  });
});

describe('渡せなかった指摘', () => {
  it('チケットごとに覚え、空にしたら消す。コミットが変わっても残る（書いたときのコミットを持つ）', () => {
    const s = memory();
    const list = [
      c({ path: 'a.ts', line: 3 }),
      c({ id: 'c2', head: 'h0', text: '全体' }),
    ];
    savePending(s, T, list);
    expect(loadPending(s, T)).toEqual(list);
    savePending(s, T, []);
    expect(s.data.size).toBe(0);
  });

  it('保存済みの形式で、5001字を除いた先頭50件をそのまま読む', () => {
    const s = memory();
    const saved = Array.from({ length: 50 }, (_, i) => c({ id: String(i) }));
    saved[0] = c({
      text: 'あ'.repeat(5000),
      path: 'a.ts',
      line: 1,
      removed: true,
    });
    s.setItem(
      `twin.review.pending.${T}`,
      JSON.stringify([
        c({ text: 'あ'.repeat(5001) }),
        ...saved,
        c({ id: 'extra' }),
      ]),
    );
    expect(loadPending(s, T)).toEqual(saved);
  });

  it('壊れた要素は落とす', () => {
    const s = memory();
    s.setItem(
      `twin.review.pending.${T}`,
      JSON.stringify([
        c(),
        { id: 1 },
        { ...c({ id: 'c3' }), line: 1.5 },
        'x',
        { ...c({ id: 'c4' }), text: '' },
      ]),
    );
    expect(loadPending(s, T).map((x) => x.id)).toEqual(['c1']);
  });
});

describe('相談が来たとき、返答の下書きに入れる文', () => {
  const options = [
    { number: 1, text: 'マージする', consequence: '', needsInput: false },
    {
      number: 2,
      text: '直してほしい点を書く',
      consequence: '',
      needsInput: true,
    },
  ];
  it('指摘があり、渡せる選択肢があるときだけ、「番号. 指摘」を返す', () => {
    const s = memory();
    expect(pendingReply(s, T, options, 'merge')).toBeUndefined();
    savePending(s, T, [c({ path: 'a.ts', line: 3, text: 'null' })]);
    expect(pendingReply(s, T, options, 'merge')).toBe('2. a.ts:3\nnull');
    expect(pendingReply(s, T, options, 'merge_head')).toBeUndefined();
  });
  it('最後に見た先頭のコミットと違う版に付けた指摘は、前の版の行番号と印を付ける', () => {
    const s = memory();
    saveSeen(s, T, 'new-head', 'g', new Set());
    savePending(s, T, [
      { ...c({ path: 'a.ts', line: 3, text: 'null' }), head: 'old-head' },
      { ...c({ path: 'b.ts', line: 4, text: 'ok' }), head: 'new-head' },
    ]);
    expect(pendingReply(s, T, options, 'merge')).toBe(
      '2. a.ts:3（前の版の行番号）\nnull\n\nb.ts:4\nok',
    );
  });
});
