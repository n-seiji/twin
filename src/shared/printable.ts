/**
 * 本人に見せる文字列と、許可の対象にできる入力の「見える文字だけ」の規則（仕様書 9.3.1）。
 * 双方向制御・ゼロ幅文字・ASCII 以外の文字・CR・TAB などの制御文字は、見た目を偽る（並べ替える、隠す）のに使えるので、
 * 入力に 1 文字でもあれば許可を出さず、表示するときは \u{XXXX} に置き換えて見えるようにする。Node にも DOM にも依存しない
 */

/** 印字できる ASCII（0x20-0x7E）と改行だけの文字列か */
export const isPlainText = (text: string): boolean => /^[\n -~]*$/.test(text);

/** 値（キーを含む）の中の文字列が、すべて isPlainText か。JSON にできる値だけを想定する */
export function isPlainValue(value: unknown): boolean {
  if (typeof value === 'string') return isPlainText(value);
  if (Array.isArray(value)) return value.every(isPlainValue);
  if (value !== null && typeof value === 'object')
    return Object.entries(value).every(
      ([k, v]) => isPlainText(k) && isPlainValue(v),
    );
  return true;
}

/** 印字できる ASCII と改行以外の文字を、見える \u{XXXX} にする（textContent で表示する前提。隠れた文字を残さない） */
export const escapeInvisible = (text: string): string =>
  text.replace(
    /[^\n -~]/gu,
    (ch) =>
      `\\u{${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}}`,
  );
