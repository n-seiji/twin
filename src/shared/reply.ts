/**
 * 本人が打った 1 文を、「いまの相談への答え」「分身への質問」「手順の変更の依頼」のどれかに振り分ける（core の interpretReply）の型と、
 * 境界の検証、答えの文の組み立て。Node にも DOM にも依存しない（core と renderer の両方が使う）。
 * 振り分けは本人に見せて、取り消せる間を置いてから実行する。ここでは何も送らない
 */

/** 打てる文字数。出力を貼る返答があるので、「分身に聞く」の質問より長い（質問として送るときは、そちらの上限で断られる） */
export const REPLY_TEXT_MAX_CHARS = 20000;
/** モデルに渡す文の長さの上限。これより後ろは渡さず、切ったと書き添える（返答に送るのは、切らない全文） */
export const REPLY_CLASSIFIER_MAX_CHARS = 1000;

/** 言葉では実行しない選択肢を選んだときに添える、プログラムの文 */
export const NEEDS_BUTTON_NOTICE =
  '言葉だけでは実行しません。ボタンで確定してください';

/** 確認のコメントの選択肢が、分身が出したときの文面と違うときの、プログラムの文 */
export const CHANGED_NOTICE =
  '確認の文面が、分身が出したときから変わっています。文では選べないので、ボタンで答えてください';

export type ReplyInterpretation =
  /** 確認のコメントの選択肢が、core が出したときの記録と違う（書き換えられた）。何も文では選ばない。モデルは呼んでいない */
  | { kind: 'changed'; notice: string }
  /** 見ていた確認が、いまの確認ではない（答え済み、別の確認が出た、返答待ちでなくなった）。モデルは呼んでいない */
  | { kind: 'stale' }
  /**
   * 選択肢への答え。送る返答の文は、画面には返さない（画面が書き換えられるものを、送る文にしないため）。
   * 返すのは、core が預かった返答の id（interpretationId）で、本人が確かめたあとに sendTypedReply(id, interpretationId) で送る。
   * 送らないなら cancelTypedReply。id は推測できず、10 分で切れ、1 回だけ使える。option、optionLabel、consequence は押した行との照合に、understood は読み取り結果の表示に使う
   */
  | {
      kind: 'answer';
      interpretationId: string;
      option: number;
      optionLabel: string;
      consequence?: string;
      understood: string;
    }
  /** 選択肢は分かったが、実行を伴うので言葉では選ばせない。返答は返さない。ボタンで確定してもらう */
  | {
      kind: 'needs_button';
      option: number;
      understood: string;
      notice: string;
    }
  /**
   * 選択肢は選ばず、この文を方針として分身に渡す。answer と同じに、core が預かった返答の id で送る。
   * 返答の 1 行目はプログラムが書く文で、選択肢の選びとして読まれない（composeDirection）
   */
  | { kind: 'direction'; interpretationId: string; understood: string }
  /** この相談をあとにしたい */
  | { kind: 'later'; understood: string }
  /** 分身への質問。本人の文を、そのまま「分身に聞く」に送る */
  | { kind: 'question'; understood: string }
  /** 手順の変更の依頼。本人の文を、そのまま「分身に聞く」に送る（手順の変更の提案は、そちらが検証して出す） */
  | { kind: 'procedure'; understood: string }
  /** 決められなかった。question は分身の聞き返しとして見せる、プログラムが決めた文（モデルの文は使わない。core/reply-routing.ts の UNCLEAR_SENTENCES） */
  | { kind: 'unclear'; question: string };

/** sendTypedReply と cancelTypedReply の境界の検証 */
export function parseTypedReplyRequest(
  ticket: unknown,
  interpretationId: unknown,
): { ticket: string; interpretationId: string } {
  if (typeof ticket !== 'string' || !ticket)
    throw new Error('チケットの指定が違います');
  if (
    typeof interpretationId !== 'string' ||
    !interpretationId ||
    interpretationId.length > INTERPRETATION_ID_MAX_CHARS
  )
    throw new Error('返答の指定が違います');
  return { ticket, interpretationId };
}

/** 預かった返答の id（UUID）の文字数の上限 */
const INTERPRETATION_ID_MAX_CHARS = 64;

export interface ReplyRequest {
  ticket: string;
  consultationId: number;
  text: string;
  /** 本人が「この文をそのまま方針として渡す」を選んだ。モデルは呼ばず、選択肢は選ばない */
  direction: boolean;
}

/** RPC の境界で、型と大きさを確かめる。チケットの形式と repo は、service が他の RPC と同じに確かめる */
export function parseReplyRequest(
  ticket: unknown,
  consultationId: unknown,
  text: unknown,
  direction: unknown = false,
): ReplyRequest {
  if (typeof ticket !== 'string' || !ticket)
    throw new Error('チケットの指定が違います');
  if (!Number.isSafeInteger(consultationId) || (consultationId as number) <= 0)
    throw new Error('確認の指定が違います（コメントの id は正の整数です）');
  if (typeof direction !== 'boolean')
    throw new Error('方針として渡すかの指定が違います');
  if (typeof text !== 'string' || !text.trim())
    throw new Error('返答を入力してください');
  const length = [...text].length;
  if (length > REPLY_TEXT_MAX_CHARS)
    throw new Error(
      `返答は ${REPLY_TEXT_MAX_CHARS} 文字までです（${length} 文字ありました）`,
    );
  return {
    ticket,
    consultationId: consultationId as number,
    text: text.trim(),
    direction,
  };
}

/** 貼った文字を囲むコードの囲み。中の ``` より長くして、囲みを閉じさせない（renderer と core の両方が使う） */
export function fenced(text: string): string {
  const longest = Math.max(
    0,
    ...(text.match(/`+/g) ?? []).map((m) => m.length),
  );
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${text}\n${fence}`;
}

/** 方針として渡す返答の 1 行目。プログラムが書く。番号でも選択肢の文でもないので、どの読み手も選択肢の選びとは読まない */
export const DIRECTION_HEAD = '選択肢は選ばず、この文を方針として渡します';

/** 受け取った内容の 1 文（方針として渡すとき） */
export const DIRECTION_UNDERSTOOD =
  '選択肢は選ばず、この文を方針として分身に渡します';

/**
 * 選択肢を選ばず、打った文を方針として渡す返答。1 行目は DIRECTION_HEAD、空行、そのあとに打った文そのまま。
 * 着地の返答の読み（1 行目だけを見る）、PR の作り直しの合図（先頭の番号）、許可（返答の全文が一致）の
 * どれも、打った文が何であっても、これを選択肢の選びとは読めない
 */
export function composeDirection(typed: string): string {
  return `${DIRECTION_HEAD}\n\n${typed.trim()}`;
}

const toHalfWidthDigits = (text: string): string =>
  text.replace(/[０-９]/g, (c) =>
    String.fromCharCode(c.charCodeAt(0) - 0xfee0),
  );

/** 打った文が番号だけ（前後の空白、半角と全角の数字、末尾の . 。 番を許す）のとき、その番号 */
const NUMBER_ONLY = /^(\d{1,3})番?[.．。]?$/;
/**
 * 文頭の番号。数字のあとが 番 . 。 ) 、 で のどれかのときだけ番号とみなす
 * （「3 時間後に」のように、数字で始まるだけの文は番号ではない）
 */
const NUMBER_LEAD = /^(\d{1,3})\s*(?:番|[.．。)）、,，]|で)/;

export function numberOnly(typed: string): number | undefined {
  const m = NUMBER_ONLY.exec(toHalfWidthDigits(typed.trim()));
  return m ? Number(m[1]) : undefined;
}

/** 数字と空白だけで文が続くとき、数字が数や量（3 時間後、5 件）なら、番号ではない */
const QUANTITY_AFTER =
  /^(?:時|分|秒|日|週|月|年|回|件|個|つ|人|本|行|枚|%|％|円|ドル)/;

/** 「3 道具を使わずに書き直して」のように、番号で始まって文が続く入力の、番号と、番号のあとの文 */
export function numberWithText(
  typed: string,
): { number: number; text: string } | undefined {
  const text = typed.trim();
  // 全角の数字を半角にしても文字数は変わらないので、同じ位置で切れる
  const half = toHalfWidthDigits(text);
  const m = NUMBER_LEAD.exec(half) ?? /^(\d{1,3})\s+/.exec(half);
  if (!m) return undefined;
  const rest = text
    .slice(m[0].length)
    .replace(/^[\s、,，]+/, '')
    .trim();
  if (
    !rest ||
    /^(?:で|です)[。.!！]*$/.test(rest) ||
    (!NUMBER_LEAD.test(half) && QUANTITY_AFTER.test(rest))
  )
    return undefined;
  return { number: Number(m[1]), text: rest };
}

export function leadingNumber(typed: string): number | undefined {
  const m = NUMBER_LEAD.exec(toHalfWidthDigits(typed.trim()));
  return m ? Number(m[1]) : undefined;
}

/**
 * 選んだ選択肢と、本人が打った文から、answerTicket に渡す返答を組む（renderer の answerText と同じ形）。
 * 1 行目は「番号. 選択肢の文」。入力が要る選択肢は、打った文を貼った文字として囲んで添える。
 * そうでなければ補足として次の行に添える（番号だけの文には添えない）。モデルの文は入らない
 */
export function composeAnswer(
  option: { number: number; text: string; needsInput: boolean },
  typed: string,
): string {
  const head = `${option.number}. ${option.text}`;
  if (option.needsInput) return `${head}\n\n${fenced(typed)}`;
  return numberOnly(typed) !== undefined ? head : `${head}\n${typed}`;
}
