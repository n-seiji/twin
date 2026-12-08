import { describe, expect, it } from 'vitest';
import {
  ALWAYS_ASK,
  AUTONOMY_OPTIONS,
  afterCreateNote,
  autonomyMeaning,
} from '../src/renderer/autonomy';
import { PERMISSION_REASONS } from '../src/shared/ask-group';
import { KIND_WORDS } from '../src/shared/blocked';
import { STAGE_LABEL } from '../src/shared/types';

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

describe('任せ方の意味（駅の言葉で）', () => {
  it('どの任せ方も、聞く場所を駅の名前で言い、3 つとも違う文になる', () => {
    const text = (['assist', 'supervised', 'dark'] as const).map(
      autonomyMeaning,
    );
    expect(new Set(text).size).toBe(3);
    for (const t of text) expect(t).toContain(`「${STAGE_LABEL.report}」`);
    expect(text[0]).toContain('PR を出す前');
    expect(text[1]).toContain('マージするかを毎回');
    expect(text[2]).toContain('聞かずに');
    expect(text[2]).toContain('AI レビュアー');
  });
});

describe('どの任せ方でも必ず聞くもの', () => {
  it('許可の種類の定数から、PR を出す前（任せ方で変わる）を除いたものと一致する', () => {
    expect(ALWAYS_ASK.map((a) => a.reason)).toEqual(
      PERMISSION_REASONS.filter((r) => r !== 'open_pr'),
    );
  });

  it('どれも言い方を持ち、許可の相談の見出しと同じ言い方の元（KIND_WORDS）に項目がある', () => {
    for (const a of ALWAYS_ASK) {
      expect(a.label).not.toBe('');
      expect(KIND_WORDS[a.reason]).toBeTruthy();
    }
  });
});
