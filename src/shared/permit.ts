/**
 * 止めた操作を「許可する」答え（仕様書 9.3.1）の、画面と core が共有する形。Node にも DOM にも依存しない。
 * 許可できるかどうかと、見せる全文は、core の記録（TWIN_HOME の state/denials.jsonl）が決める。
 * 確認のコメントの文面は、選択肢の見た目に使うだけで、許可の根拠にはしない
 */

/** 許可の選択肢の文面。確認のコメントと画面が、この文面で許可の選択肢を見分ける（許可の根拠は core の記録） */
export const PERMIT_OPTION_TEXT = '許可する（分身が実行して続ける）';

/** 許可の選択肢を選んだときの、送るボタンの名前 */
export const PERMIT_SUBMIT_LABEL = '許可して続ける';

/** 本人に見せる、許可する操作の 1 件。display は道具の入力の全文（切らない） */
export interface PermitCall {
  /** 止めた操作の番号（1 始まり） */
  n: number;
  tool: string;
  display: string;
  /** 正規化した入力の文字数（公開コメントの控えと見比べる） */
  length: number;
  /** 正規化した入力の SHA-256。許可が指す入力の同一性の印 */
  sha256: string;
}

/** getTicket が返す、いまの確認の許可の中身。core の記録から作る */
export interface PermitOffer {
  /** 確認のコメントの id */
  commentId: number;
  /** 許可の選択肢の番号 */
  option: number;
  calls: PermitCall[];
}

/** 許可の選択肢か（文面で見分ける） */
export const isPermitOption = (o: { text: string }): boolean =>
  o.text === PERMIT_OPTION_TEXT;

const callsKey = (o: PermitOffer) =>
  o.calls.map((c) => [c.n, c.tool, c.sha256] as const);

/** 許可の中身の同一性（確認のコメントの id を含まない）。同じ操作の許可だけを 1 つにまとめるための鍵 */
export const permitSignature = (o: PermitOffer): string =>
  JSON.stringify([o.option, callsKey(o)]);

/** 送る直前に、見せたものと読み直したものが同じかを確かめる鍵（確認のコメントの id を含む） */
export const permitKey = (o: PermitOffer): string =>
  JSON.stringify([o.commentId, o.option, callsKey(o)]);
