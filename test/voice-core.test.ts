import { describe, expect, it, vi } from 'vitest';
import { createVoice, type Speaker } from '../src/core/voice';

const speaker = (): Speaker => ({
  speak: vi.fn((text: string) => ({
    audio: new Float32Array(text.length),
    sampleRate: 24000,
  })),
});

describe('core の声', () => {
  it('日本語の文を、サンプルと周波数にして返す', async () => {
    const voice = createVoice(async () => speaker());
    const out = await voice.speak('おかえりなさい。');
    expect(out?.sampleRate).toBe(24000);
    expect(out?.samples).toHaveLength(8);
  });

  it('モデルは最初に使うときに 1 度だけ読み込み、あとは使い回す', async () => {
    const load = vi.fn(async () => speaker());
    const voice = createVoice(load);
    await Promise.all([voice.speak('一つ目。'), voice.speak('二つ目。')]);
    await voice.speak('三つ目。');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('読み込みに失敗したら理由つきで投げ、次の呼び出しでやり直せる', async () => {
    const load = vi
      .fn<() => Promise<Speaker>>()
      .mockRejectedValueOnce(new Error('モデルが見つかりません'))
      .mockResolvedValue(speaker());
    const voice = createVoice(load);
    await expect(voice.speak('はい。')).rejects.toThrow(
      'モデルが見つかりません',
    );
    await expect(voice.speak('はい。')).resolves.not.toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('日本語が無い文は、モデルを読み込まずに null を返す', async () => {
    const load = vi.fn(async () => speaker());
    const voice = createVoice(load);
    await expect(voice.speak('OK #26')).resolves.toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it('文字列でないものと、長すぎる文は断る（境界の検証）', async () => {
    const voice = createVoice(async () => speaker());
    await expect(voice.speak(42 as never)).rejects.toThrow('文字列');
    await expect(voice.speak('あ'.repeat(2001))).rejects.toThrow('長すぎ');
  });
});
