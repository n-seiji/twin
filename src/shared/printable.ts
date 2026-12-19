/**
 * 本人に見せる文字列の変換（escapeHiddenChars など）と、許可の対象にできる入力の「見える文字だけ」の規則（仕様書 9.3.1）。
 * 許可の対象にできる入力は、印字できる ASCII と改行だけ（isPlainText）。1 文字でも他の文字があれば許可を出さない。
 * 表示は、読む人から文字を隠す・並べ替えるものだけを \u{XXXX} にして、日本語などの普通の文字は読める形のまま出す。Node にも DOM にも依存しない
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

const hex = (ch: string): string =>
  `\\u{${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}}`;

/**
 * 読む人から文字を隠す、または並べ替える文字。普通の文字（日本語を含む）は含めない。
 * 制御文字（改行以外）、DEL、双方向制御、ゼロ幅・見えない整形文字、異体字選択子、タグ文字、行・段落の区切り、
 * 普通でない空白（見た目が空白と区別できない）、対にならないサロゲート
 */
export const HIDDEN_CHARS =
  // eslint-disable-next-line no-control-regex, no-misleading-character-class -- 制御文字も結合文字も意図して照合する
  /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u00A0\u00AD\u034F\u061C\u115F\u1160\u1680\u180B-\u180F\u2000-\u200F\u2028-\u202F\u205F-\u206F\u3000\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\uD800-\uDFFF\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;

/**
 * 本人に見せる文字列から、文字を隠す・並べ替えるものだけを、見える \u{XXXX} にする（textContent で表示する前提）。
 * 日本語などの普通の文字はそのまま残す。改行も残す
 */
export const escapeHiddenChars = (text: string): string =>
  text.replace(HIDDEN_CHARS, hex);

const URL_AUTHORITY = /\bhttps?:\/\/[^\s/?#'"]*/giu;

/** URL のホストの中の ASCII 以外の文字を \u{XXXX} にする（似た文字で別のホストに見せる偽装を見えるようにする）。ホスト以外は変えない */
export const escapeHostNonAscii = (text: string): string =>
  text.replace(URL_AUTHORITY, (m) => m.replace(/[^ -~]/gu, hex));

/** 本人に見せる文字列の標準の変換（画面、GitHub のコメント、説明）。隠す文字と、ホストの ASCII 以外を見える形にする */
export const escapeForDisplay = (text: string): string =>
  escapeHostNonAscii(escapeHiddenChars(text));
