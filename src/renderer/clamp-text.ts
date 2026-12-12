/**
 * 本人が打った長い文（貼った出力、集めた指摘）を、会話に出すときの畳み方（DOM に依存しない）。
 * 長い文が数える行や入力を押し出さないよう、先頭の数行だけを出し、全文は「全文」で開く
 */

export const CLAMP_LINES = 3;
export const CLAMP_CHARS = 240;

export function clampText(text: string): { shown: string; clipped: boolean } {
  const lines = text.split('\n').slice(0, CLAMP_LINES).join('\n');
  const chars = [...lines];
  const shown =
    chars.length > CLAMP_CHARS ? chars.slice(0, CLAMP_CHARS).join('') : lines;
  return shown.length < text.length
    ? { shown: `${shown.trimEnd()}…`, clipped: true }
    : { shown: text, clipped: false };
}
