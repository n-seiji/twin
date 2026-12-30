import { describe, expect, it } from 'vitest';
import { floatToInt16 } from '../src/shared/pcm';

describe('Float32 → Int16', () => {
  it('-1〜1 を 16 ビットの範囲に伸ばす', () => {
    const out = floatToInt16(new Float32Array([0, 0.5, -0.5, 1, -1]));
    expect(Array.from(out)).toEqual([0, 16384, -16384, 32767, -32768]);
  });

  it('範囲を超えた値は端に丸める（折り返さない）', () => {
    const out = floatToInt16(new Float32Array([1.5, -3, 100]));
    expect(Array.from(out)).toEqual([32767, -32768, 32767]);
  });

  it('NaN は無音にする', () => {
    expect(Array.from(floatToInt16(new Float32Array([NaN])))).toEqual([0]);
  });

  it('入力は書き換えず、同じ長さの Int16Array を返す', () => {
    const input = new Float32Array([0.25, -0.25]);
    const out = floatToInt16(input);
    expect(out).toBeInstanceOf(Int16Array);
    expect(out).toHaveLength(2);
    expect(Array.from(input)).toEqual([0.25, -0.25]);
  });
});
