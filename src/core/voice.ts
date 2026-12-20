import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { hasJapanese } from '../shared/speech';
import type { Speech } from '../shared/types';

/**
 * 声（R-31）。chibi-runtime の音声合成を、この Mac の中（core）で動かす。モデルは同梱で、動かすときに外から取らない。
 * 合成は同期の WebAssembly で core のイベントループを塞ぐが、実測で再生時間の 50 倍ほど速いので、いまは分けない。
 * 画面（renderer）で動かさないのは、配ったアプリが file:// で画面を読み、chibi-runtime はそこからモデルを読めないから。
 */

export interface Speaker {
  speak(text: string): { audio: Float32Array; sampleRate: number };
}

/** 渡された文の上限（画面で整えた文は 400 文字以内。それを大きく超えるものは画面以外から来ている） */
const MAX_CHARS = 2000;

/** chibi-runtime は ESM だけで、core は CJS にまとめるので、動的 import で読む（バンドルせず node_modules から） */
export async function loadChibi(modelsDir: string): Promise<Speaker> {
  const { load } = await import('chibi-runtime/tts');
  return load('chibi-tts', {
    base: pathToFileURL(path.resolve(modelsDir)).href,
  });
}

export function createVoice(loader: () => Promise<Speaker>) {
  let speaker: Promise<Speaker> | undefined;
  const get = () => {
    speaker ??= loader().catch((error: unknown) => {
      // 失敗を覚えない（モデルを置き直したあとの呼び出しでやり直せる）
      speaker = undefined;
      throw error;
    });
    return speaker;
  };
  return {
    /** 日本語が無い文は null（モデルも読み込まない） */
    async speak(text: string): Promise<Speech | null> {
      if (typeof text !== 'string')
        throw new Error('読み上げる文が文字列ではありません');
      if (text.length > MAX_CHARS)
        throw new Error(`読み上げる文が長すぎます（${MAX_CHARS} 文字まで）`);
      if (!hasJapanese(text)) return null;
      const { audio, sampleRate } = (await get()).speak(text);
      return { samples: audio, sampleRate };
    },
  };
}
