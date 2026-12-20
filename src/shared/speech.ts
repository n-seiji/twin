/**
 * 声に出す前の文の整え（Node にも DOM にも依存しない）。画面は、ここで整えた文だけを core の音声に渡す。
 * 音声モデルは日本語の文しか読めず、記号や URL を渡すと、記号のまま読んだり黙ったりする。読み上げでは意味が落ちるものは消す。
 */

/** 1 度に読む長さ。長い返事を最後まで読むと、聞き終わるのを待たされる */
export const SPEECH_MAX_CHARS = 400;

const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

/** 音声モデルが読めるのは、ひらがな・カタカナ・漢字のどれかを含む文 */
export const hasJapanese = (text: string): boolean => JAPANESE.test(text);

// `owner/repo#12` か `#12`（shared/chat.ts の参照と同じ読み方）
const REF = /(?<![\w/.-])(?:[\w.-]+\/[\w.-]+)?#(\d+)(?!\w)/g;

/** 行の頭の Markdown の記号（見出し・引用・箇条書き・番号） */
const LINE_MARK = /^\s*(?:#{1,6}\s+|>+\s*|[-*+]\s+|\d+[.)]\s+)/;

/** 1 行を、声に出せる形にする。空になれば空 */
function lineOf(raw: string): string {
  if (/^[\s|:-]*$/.test(raw) || /^\s*([-*_]\s*){3,}$/.test(raw)) return '';
  const line = raw
    .replace(LINE_MARK, '')
    .replace(/\*+|~~|__/g, '')
    .replace(/(?<!\w)_([^_]+)_(?!\w)/g, '$1')
    .replace(REF, '$1 番')
    .replace(/[|（）()]/g, '、')
    .replace(/\s+/g, ' ')
    .replace(/\s*、\s*/g, '、')
    .replace(/^[、\s]+|[、\s]+$/g, '');
  if (!line) return '';
  return /[。！？!?]$/.test(line) ? line : `${line}。`;
}

/** 長すぎるときは、上限の手前の、文の切れ目（なければ読点）で切る */
function capped(text: string): string {
  if (text.length <= SPEECH_MAX_CHARS) return text;
  const head = text.slice(0, SPEECH_MAX_CHARS);
  const half = SPEECH_MAX_CHARS / 2;
  for (const end of [/[。！？!?](?!.*[。！？!?])/s, /、(?!.*、)/s]) {
    const at = head.search(end);
    if (at >= half) return head.slice(0, at + 1);
  }
  return head;
}

/** 分身の返事や状況の文を、読み上げる文にする。日本語が残らなければ空（読み上げを呼ばない） */
export function speechText(raw: string): string {
  const text = raw
    .replace(/```[\s\S]*?(?:```|$)/g, '\n')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`[^`\n]*`/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .split('\n')
    .map(lineOf)
    .join('')
    .replace(/\s*。\s*/g, '。')
    .replace(/、{2,}/g, '、')
    .replace(/、+。/g, '。')
    .replace(/。+、/g, '。')
    .replace(/。{2,}/g, '。');
  return hasJapanese(text) ? capped(text) : '';
}
