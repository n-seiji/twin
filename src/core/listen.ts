import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MAX_TRANSCRIBE_SAMPLES } from '../shared/pcm';

/**
 * 声の入力（R-33）。chibi-runtime の音声認識（chibi-asr）を、この Mac の中（core）で動かす。音は外へ送らない。
 * 置き場所と動的 import の理由は voice.ts（声の出力、R-31）と同じ。認識は 20 秒の音を 1 秒足らずで終えるので、いまは分けない。
 */

export interface Recognizer {
  /** 16 kHz・モノラルの Int16 を受け取り、JSON の文字列（sel: 表示する文、kana: 読み）を返す */
  recognize(samples: Int16Array): string;
}

/** 受け取る音の上限。画面は 20 秒で止める（MAX_DICTATION_SECONDS）。モデルは 20 秒以下で学習したので、余裕を見ても 30 秒まで */
export const MAX_LISTEN_SAMPLES = MAX_TRANSCRIBE_SAMPLES;

export async function loadAsr(modelsDir: string): Promise<Recognizer> {
  const { load } = await import('chibi-runtime/asr');
  return load('chibi-asr', {
    base: pathToFileURL(path.resolve(modelsDir)).href,
  });
}

export function createListener(loader: () => Promise<Recognizer>) {
  let recognizer: Promise<Recognizer> | undefined;
  const get = () => {
    recognizer ??= loader().catch((error: unknown) => {
      // 失敗を覚えない（モデルを置き直したあとの呼び出しでやり直せる）
      recognizer = undefined;
      throw error;
    });
    return recognizer;
  };
  return {
    /** 聞き取れなければ空の文字列 */
    async transcribe(samples: Int16Array): Promise<string> {
      // IPC を越えた値は、画面から来たものとは限らない
      if (!(samples instanceof Int16Array))
        throw new Error('聞き取る音が Int16Array ではありません');
      if (samples.length === 0) throw new Error('聞き取る音が空です');
      if (samples.length > MAX_LISTEN_SAMPLES)
        throw new Error('聞き取る音が長すぎます（30 秒まで）');
      const raw = (await get()).recognize(samples);
      let result: unknown;
      try {
        result = JSON.parse(raw);
      } catch {
        throw new Error('聞き取りの結果を読めませんでした');
      }
      const sel = (result as { sel?: unknown } | null)?.sel;
      if (typeof sel !== 'string')
        throw new Error('聞き取りの結果に文がありません');
      return sel.trim();
    },
  };
}
