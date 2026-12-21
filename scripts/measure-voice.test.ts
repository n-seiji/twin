import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createListener, loadAsr } from '../src/core/listen';
import { createVoice, loadChibi } from '../src/core/voice';
import { floatToInt16 } from '../src/shared/pcm';
import { speechText } from '../src/shared/speech';

/**
 * 本物のモデル（assets/voice-models）で、core の声を動かして測る。モデルは scripts/fetch-voice-models.mjs が置く。
 * 普段の `pnpm test` では飛ばす:
 *   MEASURE_VOICE=1 pnpm exec vitest run scripts/measure-voice.test.ts
 */

const run = process.env.MEASURE_VOICE === '1';
const MODELS = path.join(import.meta.dirname, '..', 'assets', 'voice-models');

const BRIEFING =
  'おかえりなさい。いま 2 件を進めています（#31 は実装の段階、#32 は順番待ち）。あなたの返事を待っているのは、#40 の『認証の方式』です。';
const LONG_REPLY = [
  '## いまの状況',
  '- **#31** は実装の段階で、設定ファイルの読み込み順を直しています。テストはまだ書いていません。',
  '- #32 は別の実行が終わるのを待っています。順番が来たら自動で始まります。',
  '- #40 は認証の方式を決めてもらう必要があります。選択肢は 2 つあり、どちらも既存の仕組みで足ります。',
  '詳しくは [この PR](https://github.com/n-seiji/twin/pull/42) を見てください。',
  '```sh',
  'pnpm test',
  '```',
  '原因は、設定の読み込みが 2 回走っていたことでした。1 回目は起動時、2 回目は画面を開いたときです。どちらも同じ値を読むので、2 回目を省いても結果は変わりません。ただし、画面を開いたときに設定が書き換わっていた場合は、2 回目の値が正しいので、省かずに読み直す必要があります。この点は、実装の前に確認します。',
].join('\n');

describe.skipIf(!run)('声の計測（本物のモデル）', () => {
  const voice = createVoice(() => loadChibi(MODELS));

  it('状況の文と長い返事を、実時間の何倍で作れるか', async () => {
    let t = performance.now();
    const first = await voice.speak(speechText(BRIEFING));
    const firstMs = performance.now() - t;
    expect(first?.samples.length).toBeGreaterThan(0);
    console.log(
      `1 回目（読み込み込み）: ${firstMs.toFixed(0)} ms, ${(first!.samples.length / first!.sampleRate).toFixed(2)} 秒分`,
    );

    for (const [label, text] of [
      ['状況の文', speechText(BRIEFING)],
      ['長い返事', speechText(LONG_REPLY)],
    ] as const) {
      t = performance.now();
      const out = await voice.speak(text);
      const ms = performance.now() - t;
      const seconds = out!.samples.length / out!.sampleRate;
      console.log(
        `${label}: ${text.length} 文字 → ${seconds.toFixed(2)} 秒分を ${ms.toFixed(0)} ms で作成（${(seconds / (ms / 1000)).toFixed(0)} 倍速）`,
      );
      expect(
        out!.samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0),
      ).toBeGreaterThan(0.01);
    }
  });
});

/** 24 kHz の波形を 16 kHz にする（線形補間。実機の画面は OfflineAudioContext でするので、ここは確かめる用） */
function resample(samples: Float32Array, from: number, to: number) {
  const out = new Float32Array(Math.floor((samples.length * to) / from));
  for (let i = 0; i < out.length; i++) {
    const at = (i * from) / to;
    const i0 = Math.floor(at);
    const frac = at - i0;
    out[i] = samples[i0] * (1 - frac) + (samples[i0 + 1] ?? samples[i0]) * frac;
  }
  return out;
}

describe.skipIf(!run)('声の入力の計測（本物のモデル）', () => {
  it('chibi-tts で作った文を、chibi-asr が文字にする', async () => {
    const voice = createVoice(() => loadChibi(MODELS));
    const listener = createListener(() => loadAsr(MODELS));
    const spoken = await voice.speak(
      'おかえりなさい。いま二件を進めています。',
    );
    const samples = floatToInt16(
      resample(spoken!.samples, spoken!.sampleRate, 16000),
    );
    let t = performance.now();
    const first = await listener.transcribe(samples);
    const firstMs = performance.now() - t;
    t = performance.now();
    const text = await listener.transcribe(samples);
    const ms = performance.now() - t;
    console.log(
      `${(samples.length / 16000).toFixed(2)} 秒分 → 「${text}」（1 回目 ${firstMs.toFixed(0)} ms、2 回目 ${ms.toFixed(0)} ms）`,
    );
    expect(first).toBe(text);
    expect(text).toMatch(/進め/);
  });
});
