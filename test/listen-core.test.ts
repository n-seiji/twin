import { describe, expect, it, vi } from 'vitest';
import {
  createListener,
  MAX_LISTEN_SAMPLES,
  type Recognizer,
} from '../src/core/listen';

const recognizer = (sel = 'こんにちは'): Recognizer => ({
  recognize: vi.fn(() => JSON.stringify({ sel, kana: 'コンニチハ' })),
});

const samples = (n = 16000) => new Int16Array(n);

describe('core の聞き取り', () => {
  it('音を文字にして、前後の空白を除いて返す', async () => {
    const listener = createListener(async () =>
      recognizer('  返事を書きます \n'),
    );
    await expect(listener.transcribe(samples())).resolves.toBe(
      '返事を書きます',
    );
  });

  it('何も聞き取れなければ空の文字列を返す（失敗ではない）', async () => {
    const listener = createListener(async () => recognizer(''));
    await expect(listener.transcribe(samples())).resolves.toBe('');
  });

  it('モデルは最初に使うときに 1 度だけ読み込み、あとは使い回す', async () => {
    const load = vi.fn(async () => recognizer());
    const listener = createListener(load);
    await Promise.all([
      listener.transcribe(samples()),
      listener.transcribe(samples()),
    ]);
    await listener.transcribe(samples());
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('読み込みに失敗したら理由つきで投げ、次の呼び出しでやり直せる', async () => {
    const load = vi
      .fn<() => Promise<Recognizer>>()
      .mockRejectedValueOnce(new Error('モデルが見つかりません'))
      .mockResolvedValue(recognizer());
    const listener = createListener(load);
    await expect(listener.transcribe(samples())).rejects.toThrow(
      'モデルが見つかりません',
    );
    await expect(listener.transcribe(samples())).resolves.toBe('こんにちは');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('Int16Array でないもの、空、長すぎる音は、モデルを読み込まずに断る（境界の検証）', async () => {
    const load = vi.fn(async () => recognizer());
    const listener = createListener(load);
    await expect(listener.transcribe([1, 2] as never)).rejects.toThrow(
      'Int16Array',
    );
    await expect(
      listener.transcribe(new Float32Array(10) as never),
    ).rejects.toThrow('Int16Array');
    await expect(listener.transcribe(samples(0))).rejects.toThrow('空');
    await expect(
      listener.transcribe(samples(MAX_LISTEN_SAMPLES + 1)),
    ).rejects.toThrow('長すぎ');
    expect(load).not.toHaveBeenCalled();
    await expect(
      listener.transcribe(samples(MAX_LISTEN_SAMPLES)),
    ).resolves.toBe('こんにちは');
  });

  it('モデルの答えが想定の形でなければ、理由つきで投げる', async () => {
    const listener = createListener(async () => ({
      recognize: () => 'not json',
    }));
    await expect(listener.transcribe(samples())).rejects.toThrow('聞き取り');
  });
});
