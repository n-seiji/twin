import { describe, expect, it } from 'vitest';
import { AUTONOMY_OPTIONS, afterCreateNote } from '../src/renderer/autonomy';

describe('autonomy の言い方', () => {
  it('選択肢は日本語の文で、モードの英語名を先頭に出さない', () => {
    expect(AUTONOMY_OPTIONS.map((o) => o.value)).toEqual([
      'assist',
      'supervised',
      'dark',
    ]);
    for (const o of AUTONOMY_OPTIONS)
      expect(o.label).not.toMatch(/^(assist|supervised|dark)/i);
    expect(AUTONOMY_OPTIONS.map((o) => o.label)).toEqual([
      'ブランチの中の作業まで任せる（PR を出す前に聞く）',
      'PR を出すまで任せる（マージの前に聞く）',
      'マージまで任せる（人が見るべきと判断したときだけ聞く）',
    ]);
  });

  it('「マージまで任せる」には、実験的であることの注意を添える（ほかの選択肢には添えない）', () => {
    const caveat = (v: string) =>
      AUTONOMY_OPTIONS.find((o) => o.value === v)?.caveat;
    expect(caveat('dark')).toContain('実験的');
    expect(caveat('assist')).toBeUndefined();
    expect(caveat('supervised')).toBeUndefined();
  });

  it('Issue を作ったあとに何が起きるかを、任せ方に合わせて書く', () => {
    expect(afterCreateNote('supervised')).toBe(
      '分身がすぐ着手し、PR を出し、マージの前にあなたに聞きます。調査なら、報告を Issue にコメントします。',
    );
    expect(afterCreateNote('assist')).toContain(
      'PR を出す前にあなたに聞きます',
    );
    expect(afterCreateNote('dark')).toContain(
      '人が見るべきと判断したときだけ、あなたに聞きます',
    );
  });
});
