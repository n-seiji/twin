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

/** 前の版に付けた指摘の行番号は、いまの版の行を指さない。分身が取り違えないよう、送る文に印を付ける */
export const OLD_VERSION_MARK = '（前の版の行番号）';

/** 指摘を付けた版が、いまの版と違うか。行番号の出どころが分からなければ前の版と同じ印を付ける */
export const onOldVersion = (
  c: Pick<ReviewComment, 'head' | 'path' | 'line'>,
  head: string | undefined,
): boolean =>
  c.head ? Boolean(head && c.head !== head) : placeOf(c) !== undefined;

/** 1 つの指摘の文。場所があれば 1 行目に path:line（前の版に付けたものは印を付ける）。stale は、印を付けた形 */
function block(c: ReviewComment, stale: boolean): string {
  const place = placeOf(c);
  return place
    ? `${place}${stale ? OLD_VERSION_MARK : ''}\n${c.text.trim()}`
    : c.text.trim();
}

/** 指摘を 1 つの文にする。指摘どうしは空行で分ける。head は、いまの変更の先頭のコミット */
export function composeComments(
  comments: readonly ReviewComment[],
  head?: string,
): string {
  return comments.map((c) => block(c, onOldVersion(c, head))).join('\n\n');
}

/** 送る文。選択肢の番号に、指摘を続ける（「2. …」。番号のあとの「.」で、core が番号と読む） */
export const composeFixReply = (
  optionNumber: number,
  comments: readonly ReviewComment[],
  head?: string,
): string => `${optionNumber}. ${composeComments(comments, head)}`;

const apart = (body: string, at: number, end: number): boolean =>
  (at === 0 || body.slice(at - 2, at) === '\n\n') &&
  (end === body.length || body.slice(end, end + 2) === '\n\n');

/**
 * 渡した返答の文に入っていた指摘（一覧から外してよいもの）。文は、書き直されているかもしれない
 * （返答の下書きに入れた指摘を、本人が直して送った、など）ので、「指摘の文が、空行で区切られた 1 つのかたまりとして、そのまま入っているか」で決める。
 * 選択肢の番号が違う返答、書き直されて見つからない指摘は、入っていないものとして残す（二重に渡すほうが、失うより安い）。
 * 前の版に付けた指摘は、印の有る無しのどちらの形でも探す
 */
export function sentComments(
  comments: readonly ReviewComment[],
  optionNumber: number,
  sent: string,
): string[] {
  const lead = `${optionNumber}. `;
  if (!sent.startsWith(lead)) return [];
  const body = sent.slice(lead.length);
  const has = (piece: string): boolean => {
    for (
      let at = body.indexOf(piece);
      at >= 0;
      at = body.indexOf(piece, at + 1)
    )
      if (apart(body, at, at + piece.length)) return true;
    return false;
  };
  return comments
    .filter((c) => has(block(c, false)) || has(block(c, true)))
    .map((c) => c.id);
}

export const tooLong = (text: string): boolean =>
  text.length > REPLY_TEXT_MAX_CHARS;
