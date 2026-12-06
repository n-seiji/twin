import { describe, expect, it } from 'vitest';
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

describe('shouldRedrawDetail', () => {
  it('選んだ課題の実行の状態が変わらなければ描き直さない', () => {
    expect(shouldRedrawDetail('a', { running: 'b' }, { running: 'c' })).toBe(
      false,
    );
    expect(shouldRedrawDetail('a', {}, { running: 'b' })).toBe(false);
  });

  it('選んだ課題が動き始めた・止まったときは描き直す', () => {
    expect(shouldRedrawDetail('a', {}, { running: 'a' })).toBe(true);
    expect(shouldRedrawDetail('a', { running: 'a' }, {})).toBe(true);
  });

  it('何も選んでいなければ描き直さない', () => {
    expect(shouldRedrawDetail(undefined, {}, { running: 'a' })).toBe(false);
  });
});
