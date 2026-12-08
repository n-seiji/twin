import { textChoosable } from '../shared/reply-policy';
import { REPLY_TEXT_MAX_CHARS } from '../shared/reply';
import type { Escalation } from '../shared/escalation';

/**
 * 「PR を見る」画面の指摘を、分身に渡す返答の文にする（DOM に依存しない）。
 * 渡す道は新しく作らず、打った文の流れ（interpretReply → sendTypedReply）に、「番号. 本文」の形で入れる。
 * 番号のあとに文が続き、その番号が入力の要る「書く」選択肢なら、core がモデルを呼ばずに決める
 */

/** 着地の確認（マージ、マージを止めた確認）の「直してほしい点を書く」。core/landing.ts の文面と同じ（test が突き合わせる） */
export const FIX_LABEL = '直してほしい点を書く';

/** 指摘を渡せる確認の種類。作業用のコピーの状態を聞く確認（review_blocked）にも同じ文面があるが、コードの指摘を渡す場ではない */
const FIX_REASONS: readonly string[] = ['merge', 'merge_blocked'];

export interface ReviewComment {
  id: string;
  /** 付けた行。無ければ PR 全体への指摘 */
  path?: string;
  line?: number;
  /** 削除された行（削除前の行番号） */
  removed?: boolean;
  text: string;
  /** 書いたときの変更の先頭のコミット。いまと違えば、前の版に付けた指摘 */
  head: string;
}

type Option = Escalation['options'][number];

/** いまの相談で、指摘を渡せる選択肢。言葉で選べて、入力が要るものだけ（そうでなければ、渡す道は無い） */
export function fixOption(
  options: readonly Option[],
  reason: string | undefined,
): Option | undefined {
  if (!reason || !FIX_REASONS.includes(reason)) return undefined;
  return options.find(
    (o) =>
      o.text === FIX_LABEL && o.needsInput && textChoosable(reason, o.text),
  );
}

export const placeOf = (
  c: Pick<ReviewComment, 'path' | 'line' | 'removed'>,
): string | undefined =>
  c.path === undefined || c.line === undefined
    ? undefined
    : `${c.path}:${c.line}${c.removed ? '（削除前）' : ''}`;

/** 指摘を 1 つの文にする。場所があれば、1 行目に path:line。指摘どうしは空行で分ける */
export function composeComments(comments: readonly ReviewComment[]): string {
  return comments
    .map((c) => {
      const place = placeOf(c);
      return place ? `${place}\n${c.text.trim()}` : c.text.trim();
    })
    .join('\n\n');
}

/** 送る文。選択肢の番号に、指摘を続ける（「2. …」。番号のあとの「.」で、core が番号と読む） */
export const composeFixReply = (
  optionNumber: number,
  comments: readonly ReviewComment[],
): string => `${optionNumber}. ${composeComments(comments)}`;

export const tooLong = (text: string): boolean =>
  text.length > REPLY_TEXT_MAX_CHARS;
