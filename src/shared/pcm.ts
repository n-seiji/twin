/** 声の入力（R-33）の音の形。chibi-asr は 16 kHz・モノラル・16 ビット整数を受け取る */
export const ASR_SAMPLE_RATE = 16000;

/** 画面が 1 度に録る上限（秒）。chibi-asr は 20 秒以下の発話で学習してあり、それより長いと崩れる */
export const MAX_DICTATION_SECONDS = 20;

/** core が 1 度に聞き取る上限（秒）。画面の上限より余裕を持たせてある */
export const MAX_TRANSCRIBE_SAMPLES = 30 * ASR_SAMPLE_RATE;

/** -1〜1 の波形を 16 ビット整数にする。範囲の外は端に丸め（折り返さない）、NaN は無音 */
export function floatToInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i] || 0));
    out[i] = Math.round(v < 0 ? v * 32768 : v * 32767);
  }
  return out;
}
