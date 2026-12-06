import { describe, expect, it } from 'vitest';
import { AUTONOMY_OPTIONS, afterCreateNote } from '../src/renderer/autonomy';

describe('autonomy の言い方', () => {
  it('選択肢は日本語の文で、英語のモード名を先頭に出さない', () => {
    expect(AUTONOMY_OPTIONS.map((o) => o.value)).toEqual([
      'assist',
      'supervised',
      'dark',
    ]);
    for (const o of AUTONOMY_OPTIONS) expect(o.label).not.toMatch(/^[A-Za-z]/);
    expect(AUTONOMY_OPTIONS[1]?.label).toBe(
      '下書きの PR まで任せる（マージは自分でする）',
    );
  });

  it('Issue を作ったあとに何が起きるかを、任せ方に合わせて書く', () => {
    expect(afterCreateNote('supervised')).toBe(
      '分身がすぐ着手し、PR は下書きで止まり、マージはあなたがします。調査なら、報告を Issue にコメントします。',
    );
    expect(afterCreateNote('assist')).toContain(
      'PR を出す前にあなたに聞きます',
    );
    expect(afterCreateNote('dark')).toContain('デプロイはあなたがします');
  });
});
