import { describe, expect, it } from 'vitest';
import {
  CLAMP_CHARS,
  CLAMP_LINES,
  clampText,
} from '../src/renderer/clamp-text';

describe('長い文の畳み方', () => {
  it('短い文は、そのまま', () => {
    expect(clampText('1 で')).toEqual({ shown: '1 で', clipped: false });
    const three = Array.from({ length: CLAMP_LINES }, (_, i) => `行 ${i}`).join(
      '\n',
    );
    expect(clampText(three)).toEqual({ shown: three, clipped: false });
  });

  it('行が多い文は、先頭の数行だけにする', () => {
    const r = clampText(['a', 'b', 'c', 'd', 'e'].join('\n'));
    expect(r).toEqual({ shown: 'a\nb\nc…', clipped: true });
  });

  it('1 行が長い文は、字数で切る', () => {
    const r = clampText('あ'.repeat(CLAMP_CHARS + 50));
    expect(r.clipped).toBe(true);
    expect([...r.shown]).toHaveLength(CLAMP_CHARS + 1);
  });

  it('サロゲートペアの途中で切らない', () => {
    const r = clampText('😀'.repeat(CLAMP_CHARS + 5));
    expect(r.shown.endsWith('😀…')).toBe(true);
  });
});
