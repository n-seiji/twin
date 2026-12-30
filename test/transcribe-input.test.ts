import { describe, expect, it } from 'vitest';
import { checkSamples } from '../src/main/transcribe-input';

describe('画面から来た音の検査', () => {
  it('ふつうの Int16Array は通す', () => {
    const samples = new Int16Array(16000);
    expect(checkSamples(samples)).toBe(samples);
  });

  it('Int16Array でないものは断る', () => {
    expect(() => checkSamples([1, 2, 3])).toThrow('Int16Array');
    expect(() => checkSamples(new Float32Array(10))).toThrow('Int16Array');
    expect(() => checkSamples(undefined)).toThrow('Int16Array');
  });

  it('大きな裏の領域を持つ view は断る', () => {
    const view = new Int16Array(new ArrayBuffer(1_000_000), 0, 100);
    expect(() => checkSamples(view)).toThrow('裏');
  });

  it('30 秒を超えたら断る（30 秒ちょうどは通す）', () => {
    expect(checkSamples(new Int16Array(30 * 16000)).length).toBe(480000);
    expect(() => checkSamples(new Int16Array(30 * 16000 + 1))).toThrow('30 秒');
  });
});
