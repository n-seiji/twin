import { describe, expect, it } from 'vitest';
import type { RunState } from '../src/shared/types';
import { latestWins, shouldRedrawDetail } from '../src/renderer/latest';

describe('latestWins', () => {
  it('新しい要求を始めると、古い要求の結果は捨てられる', () => {
    const l = latestWins();
    const first = l.begin();
    const second = l.begin();
    expect(l.isLatest(first)).toBe(false);
    expect(l.isLatest(second)).toBe(true);
  });

  it('cancel すると、飛んでいる要求の結果は捨てられる', () => {
    const l = latestWins();
    const t = l.begin();
    l.cancel();
    expect(l.isLatest(t)).toBe(false);
  });
});

const state = (active: Record<string, 'queued' | 'running'>): RunState => ({
  active: Object.entries(active).map(([ticket, phase]) => ({ ticket, phase })),
  last: {},
});

describe('shouldRedrawDetail', () => {
  it('自動再開の開始前に失敗したら、実行中が空のままでもその課題だけ描き直す', () => {
    const prev: RunState = { active: [], last: { a: 'waiting_ci' } };
    const next: RunState = { active: [], last: { a: 'failed' } };
    expect(shouldRedrawDetail('a', prev, next)).toBe(true);
    expect(shouldRedrawDetail('b', prev, next)).toBe(false);
    expect(shouldRedrawDetail('a', next, next)).toBe(false);
  });
  it('選んだ課題の実行の状態が変わらなければ描き直さない', () => {
    expect(
      shouldRedrawDetail('a', state({ b: 'running' }), state({ c: 'running' })),
    ).toBe(false);
    expect(shouldRedrawDetail('a', state({}), state({ b: 'running' }))).toBe(
      false,
    );
  });

  it('選んだ課題が順番に入った・動き始めた・止まったときは描き直す', () => {
    expect(shouldRedrawDetail('a', state({}), state({ a: 'queued' }))).toBe(
      true,
    );
    expect(
      shouldRedrawDetail('a', state({ a: 'queued' }), state({ a: 'running' })),
    ).toBe(true);
    expect(shouldRedrawDetail('a', state({ a: 'running' }), state({}))).toBe(
      true,
    );
  });

  it('何も選んでいなければ描き直さない', () => {
    expect(
      shouldRedrawDetail(undefined, state({}), state({ a: 'running' })),
    ).toBe(false);
  });
});
