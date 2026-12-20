import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createVoice, loadChibi } from '../src/core/voice';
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
