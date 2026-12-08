import { CHAT_QUESTION_MAX_CHARS } from './chat';

/**
 * 本人が打った 1 文を、「いまの相談への答え」「分身への質問」「手順の変更の依頼」のどれかに振り分ける（core の interpretReply）の型と、
 * 境界の検証、答えの文の組み立て。Node にも DOM にも依存しない（core と renderer の両方が使う）。
 * 振り分けは本人に見せて、取り消せる間を置いてから実行する。ここでは何も送らない
 */

/** 打てる文字数。「分身に聞く」の質問と同じ */
export const REPLY_TEXT_MAX_CHARS = CHAT_QUESTION_MAX_CHARS;

/** 言葉では実行しない選択肢を選んだときに添える、プログラムの文 */
export const NEEDS_BUTTON_NOTICE =
  '言葉だけでは実行しません。ボタンで確定してください';

export type ReplyInterpretation =
  /** 見ていた確認が、いまの確認ではない（答え済み、別の確認が出た、返答待ちでなくなった）。モデルは呼んでいない */
  | { kind: 'stale' }
  /**
   * 選択肢への答え。text は answerTicket にそのまま渡せる返答（本人が打った文を含む。モデルの文は含まない）で、
   * 渡すときは consultationId も一緒に渡す。understood は、プログラムが選んだ選択肢から作った 1 文
   */
  | {
      kind: 'answer';
      consultationId: number;
      option: number;
      text: string;
      understood: string;
    }
  /** 選択肢は分かったが、実行を伴うので言葉では選ばせない。返答は返さない。ボタンで確定してもらう */
  | {
      kind: 'needs_button';
      option: number;
      understood: string;
      notice: string;
    }
  /** この相談をあとにしたい */
  | { kind: 'later'; understood: string }
  /** 分身への質問。本人の文を、そのまま「分身に聞く」に送る */
  | { kind: 'question'; understood: string }
  /** 手順の変更の依頼。本人の文を、そのまま「分身に聞く」に送る（手順の変更の提案は、そちらが検証して出す） */
  | { kind: 'procedure'; understood: string }
  /** 決められなかった。question は分身の聞き返しとして見せる、プログラムが決めた文（モデルの文は使わない。core/reply-routing.ts の UNCLEAR_SENTENCES） */
  | { kind: 'unclear'; question: string };

export interface ReplyRequest {
  ticket: string;
  consultationId: number;
  text: string;
}

/** RPC の境界で、型と大きさを確かめる。チケットの形式と repo は、service が他の RPC と同じに確かめる */
export function parseReplyRequest(
  ticket: unknown,
  consultationId: unknown,
  text: unknown,
): ReplyRequest {
  if (typeof ticket !== 'string' || !ticket)
    throw new Error('チケットの指定が違います');
  if (!Number.isSafeInteger(consultationId) || (consultationId as number) <= 0)
    throw new Error('確認の指定が違います（コメントの id は正の整数です）');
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
  };
}

/** 貼った文字を囲むコードの囲み。中の ``` より長くして、囲みを閉じさせない（renderer の escalation-view.ts と同じ形） */
function fenced(text: string): string {
  const longest = Math.max(
    0,
    ...(text.match(/`+/g) ?? []).map((m) => m.length),
  );
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${text}\n${fence}`;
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
  return /^\d+$/.test(typed) ? head : `${head}\n${typed}`;
}
