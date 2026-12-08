import type { AnswerRecord, ConsultationRecord } from './landing';
import type { TicketComment } from '../shared/types';

/** 本人が書いた返信（分身の印が無いコメント）。Issue は他人も書けるので author で絞る */
export const isOwnerReply = (c: TicketComment, owner: string): boolean =>
  !c.byTwin && c.author === owner;

export interface ChosenOption {
  /** 選んだ選択肢の番号（1 から）と、その相談の記録にある文面 */
  number: number;
  label: string;
  /** 本人の返答に当たるコメント */
  reply: TicketComment;
  /** アプリが answers.jsonl に記録した答えか。false は、Issue に直接書かれた返信の 1 行目が、記録した文面と一致しただけ */
  recorded: boolean;
}

export interface ChosenOptionInput {
  ticket: string;
  owner: string;
  comments: TicketComment[];
  consultations: ConsultationRecord[];
  answers: AnswerRecord[];
  /** この reason の、最後の相談について調べる */
  reason: string;
}

/**
 * この reason の最後の相談に対して、本人がどの選択肢を選んだか。選んでいなければ undefined。
 * 「返信がある」ことは選んだことにならない。読むのはプログラムの記録だけで、コメントの印の文字も、返信の本文も、分身が書いた文面も信じない:
 * - 相談は、core の記録（consultations.jsonl）にあるもの。選択肢の文面は、記録した labels から取る
 * - 返答は、その相談より後で次の相談より前の、本人の最後の返信
 * - アプリが記録した答え（answers.jsonl の option）が、この相談とこの返信のものなら、その番号。ただし返信の 1 行目が
 *   「番号. 記録した文面」のままであること（あとで書き換えられた返信は認めない）
 * - 記録が無い返信は、1 行目が「番号. 記録した文面」に一致したときだけ、その番号（着地の読み方と同じ）。recorded: false で返す。
 *   Issue には分身も本人の名前で書けるので、実行や権限につながる選択肢は、呼び出し側が recorded を見て決める
 */
export function chosenOption(
  input: ChosenOptionInput,
): ChosenOption | undefined {
  const { ticket, owner, comments, reason } = input;
  const isAsk = (c: TicketComment) =>
    c.author === owner && c.marker?.kind === 'escalation';
  const at = comments.findLastIndex(
    (c) => isAsk(c) && c.marker?.attrs.reason === reason,
  );
  const ask = comments[at];
  if (!ask) return undefined;
  const labels = input.consultations.find(
    (r) => r.ticket === ticket && r.commentId === ask.id && r.reason === reason,
  )?.labels;
  if (!labels?.length) return undefined;

  const rest = comments.slice(at + 1);
  const next = rest.findIndex(isAsk);
  const reply = (next < 0 ? rest : rest.slice(0, next))
    .filter((c) => isOwnerReply(c, owner))
    .at(-1);
  if (!reply) return undefined;

  const first = (reply.body.trim().split('\n')[0] ?? '')
    .trim()
    .replace(/（推奨）$/, '');
  const matches = (n: number) =>
    labels[n - 1] !== undefined && first === `${n}. ${labels[n - 1]}`;

  const answer = input.answers.find(
    (a) =>
      a.ticket === ticket &&
      a.consultationCommentId === ask.id &&
      a.commentId === reply.id &&
      a.option !== undefined,
  );
  if (answer?.option !== undefined && matches(answer.option))
    return {
      number: answer.option,
      label: labels[answer.option - 1]!,
      reply,
      recorded: true,
    };
  const n = labels.findIndex((_, i) => matches(i + 1)) + 1;
  return n > 0
    ? { number: n, label: labels[n - 1]!, reply, recorded: false }
    : undefined;
}
