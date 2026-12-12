import { describe, expect, it } from 'vitest';
import {
  escapeForDisplay,
  escapeHiddenChars,
  escapeHostNonAscii,
} from '../src/shared/printable';

const ch = (...codes: number[]) => String.fromCodePoint(...codes);
const u = (code: number) =>
  `\\u{${code.toString(16).toUpperCase().padStart(4, '0')}}`;

describe('escapeHiddenChars: 文字を隠す・並べ替えるものだけを見える形にする', () => {
  it('日本語などの普通の文字と改行は、そのまま残す', () => {
    const text =
      '## 理由\nIssue #22 で、README に 1 行足す。ｶﾀｶﾅ ñ é 😀 全角（かっこ）';
    expect(escapeHiddenChars(text)).toBe(text);
  });

  it('双方向制御（レビューの例を含む）', () => {
    const probe = `https://${ch(0x202e)}elpmaxe.live${ch(0x202c)}.example`;
    expect(escapeHiddenChars(probe)).toBe(
      `https://${u(0x202e)}elpmaxe.live${u(0x202c)}.example`,
    );
    for (const c of [
      0x61c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202d, 0x2066, 0x2069,
    ])
      expect(escapeHiddenChars(`a${ch(c)}b`)).toBe(`a${u(c)}b`);
  });

  it.each([
    ['C0 制御（BEL、CR、ESC）', [0x07, 0x0d, 0x1b]],
    ['TAB', [0x09]],
    ['DEL と C1', [0x7f, 0x85, 0x9f]],
    ['ゼロ幅', [0x200b, 0x200c, 0x200d, 0x2060, 0x2064, 0xfeff]],
    ['見えない整形文字', [0xad, 0x34f, 0x115f, 0x1160, 0x3164, 0xffa0]],
    ['異体字選択子とタグ文字', [0xfe00, 0xfe0f, 0xe0100, 0xe0001, 0xe007f]],
    ['行・段落の区切り', [0x2028, 0x2029]],
    ['普通でない空白', [0xa0, 0x1680, 0x2000, 0x200a, 0x202f, 0x205f, 0x3000]],
    ['対にならないサロゲート', [0xd800, 0xdc00]],
  ])('%s は \\u{XXXX} にする', (_name, codes) => {
    for (const c of codes) {
      const raw = c >= 0xd800 && c <= 0xdfff ? String.fromCharCode(c) : ch(c);
      expect(escapeHiddenChars(`a${raw}b`)).toBe(`a${u(c)}b`);
    }
  });

  it('対になったサロゲート（絵文字）は壊さない', () => {
    expect(escapeHiddenChars(ch(0x1f600))).toBe(ch(0x1f600));
  });

  it('日本語のヒアドキュメントは読める形のまま。隠れた文字だけが見える', () => {
    const doc = `cat > $TMPDIR/body.md <<'EOF'\n## 理由\nIssue #22 で、README の「開発」の節に足す。\nEOF`;
    expect(escapeHiddenChars(doc)).toBe(doc);
    expect(escapeHiddenChars(`${doc}${ch(0x202e)}`)).toBe(`${doc}${u(0x202e)}`);
  });
});

describe('escapeHostNonAscii: URL のホストの ASCII 以外だけを見える形にする', () => {
  it('ホストの中の ASCII 以外（キリル文字の a など）を escape する', () => {
    expect(escapeHostNonAscii(`curl https://ex${ch(0x430)}mple.com/x`)).toBe(
      `curl https://ex${u(0x430)}mple.com/x`,
    );
    expect(escapeHostNonAscii(`https://例え.jp/a`)).toBe(
      `https://${u(0x4f8b)}${u(0x3048)}.jp/a`,
    );
  });

  it('ホスト以外（パス、引用符の後ろ、ほかの日本語）は変えない', () => {
    const text = `理由: https://example.com/${ch(0x30d1)}${ch(0x30b9)} を呼ぶ`;
    expect(escapeHostNonAscii(text)).toBe(text);
  });
});

describe('escapeForDisplay: 画面と GitHub のコメントの標準の変換', () => {
  it('日本語は読め、ホストの非 ASCII と隠す文字は見える', () => {
    const shown = escapeForDisplay(
      `理由 https://ex${ch(0x430)}mple.com ${ch(0x202e)}`,
    );
    expect(shown).toBe(`理由 https://ex${u(0x430)}mple.com ${u(0x202e)}`);
  });
});
