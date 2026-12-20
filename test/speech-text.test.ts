import { describe, expect, it } from 'vitest';
import {
  SPEECH_MAX_CHARS,
  hasJapanese,
  speechText,
} from '../src/shared/speech';

describe('speechText', () => {
  it('ホームの状況の文は、カッコを読点に、#31 を「31 番」にして読める形にする', () => {
    const briefing =
      'おかえりなさい。いま 2 件を進めています（#31 は実装の段階、#32 は順番待ち）。あなたの返事を待っているのは、#40 の『認証の方式』です。';
    expect(speechText(briefing)).toBe(
      'おかえりなさい。いま 2 件を進めています、31 番 は実装の段階、32 番 は順番待ち。あなたの返事を待っているのは、40 番 の『認証の方式』です。',
    );
  });

  it('owner/repo#26 の形も「26 番」と言う（repo の名前は読まない）', () => {
    expect(speechText('n-seiji/twin#26 は止まっています。')).toBe(
      '26 番 は止まっています。',
    );
  });

  it('Markdown の見出し・強調・箇条書きの記号は読まない', () => {
    const reply = [
      '## いまの状況',
      '',
      '- **#26** は実装中です',
      '- _#27_ は返事待ちです',
      '1. まず確認します',
    ].join('\n');
    expect(speechText(reply)).toBe(
      'いまの状況。26 番 は実装中です。27 番 は返事待ちです。まず確認します。',
    );
  });

  it('コードブロックとインラインコードは読み飛ばす', () => {
    const reply = [
      '原因は設定です。',
      '```sh',
      'rm -rf node_modules',
      '```',
      '`pnpm install` を実行します。',
    ].join('\n');
    expect(speechText(reply)).toBe('原因は設定です。を実行します。');
  });

  it('閉じていないコードブロックは、最後まで読み飛ばす', () => {
    expect(speechText('試してみます。\n```\nnpm test')).toBe('試してみます。');
  });

  it('URL は読まない。リンクは文字だけ、画像は消す', () => {
    expect(
      speechText(
        '詳しくは [この PR](https://github.com/n-seiji/twin/pull/42) を見てください。https://example.com/a?b=1 も参考になります。',
      ),
    ).toBe('詳しくは この PR を見てください。も参考になります。');
    expect(speechText('![図](https://example.com/a.png)図を足しました。')).toBe(
      '図を足しました。',
    );
  });

  it('表の縦線と引用の記号は読まない', () => {
    expect(speechText('> 前回の続きです\n| 項目 | 状態 |')).toBe(
      '前回の続きです。項目、状態。',
    );
  });

  it('空白と改行は 1 つにまとめる。文末の記号がない行には句点を足す', () => {
    expect(speechText('  確認しました  \n\n\n  進めます。 ')).toBe(
      '確認しました。進めます。',
    );
  });

  it('日本語が残らないときは空文字（読み上げを呼ばない）', () => {
    expect(speechText('```\nls -la\n```')).toBe('');
    expect(speechText('https://example.com')).toBe('');
    expect(speechText('OK')).toBe('');
    expect(speechText('')).toBe('');
  });

  it(`長い返事は ${SPEECH_MAX_CHARS} 文字以内の、文の切れ目までにする`, () => {
    const sentence = 'この変更は設定ファイルの読み込み順を直すものです。';
    const out = speechText(sentence.repeat(40));
    expect(out.length).toBeLessThanOrEqual(SPEECH_MAX_CHARS);
    expect(out.endsWith('。')).toBe(true);
    expect(out.length % sentence.length).toBe(0);
  });

  it('1 文が上限より長いときは、上限で切る', () => {
    const out = speechText('あ'.repeat(SPEECH_MAX_CHARS * 2));
    expect(out.length).toBe(SPEECH_MAX_CHARS);
  });
});

describe('hasJapanese', () => {
  it('ひらがな・カタカナ・漢字のどれかがあれば true', () => {
    expect(hasJapanese('はい')).toBe(true);
    expect(hasJapanese('テスト')).toBe(true);
    expect(hasJapanese('確認')).toBe(true);
    expect(hasJapanese('OK 123 #26')).toBe(false);
  });
});
