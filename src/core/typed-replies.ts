import { randomUUID } from 'node:crypto';

/**
 * 打った文の振り分け（interpretReply）が決めた、送れる返答を預かる場所。
 * 返答の文は、画面に返さずここに置き、画面には推測できない id だけを返す。送るときは、その id だけを渡す（sendTypedReply）。
 * 画面が文を書き換えて送れる経路（answerTicket に文を渡す）に、「言葉では選べない選択肢」の判定を載せないため
 */

/** 預かる時間。本人が見て、取り消せる間を置いて送るのに足りる長さ */
export const TYPED_REPLY_TTL_MS = 10 * 60 * 1000;
/** 預かる数の上限。超えたら古いものから捨てる */
export const TYPED_REPLY_MAX = 50;

export type TypedReplyErrorCode =
  /** id が無い、期限が切れた、もう使った、別のチケットの id */
  | 'unavailable'
  /** 確認が、振り分けたときのものではなくなった（答え済み、新しい確認が出た、返答待ちでなくなった） */
  | 'stale'
  /** いまの記録では、その選択肢は言葉で選べない */
  | 'button_only'
  /** 選択肢を選ばずに方針だけを渡す返答が、いまの記録では渡せない */
  | 'no_direction'
  /** 確認の文面が、出したときから変わっている */
  | 'changed';

const MESSAGES: Record<TypedReplyErrorCode, string> = {
  unavailable:
    'この返答は送れません（時間が過ぎたか、もう送ったか、取り消しました）。もう一度打ってください',
  stale:
    '確認がすでに変わっています。いまの確認を読み直すので、そちらに答えてください',
  button_only:
    'この選択肢は、言葉では選べなくなっています。画面のボタンで答えてください',
  no_direction:
    'この相談には、選択肢を選ばずに方針だけを渡すことはできなくなっています。選択肢に沿って答えてください',
  changed:
    '確認の文面が、分身が出したときから変わっています。文では選べないので、ボタンで答えてください',
};

export class TypedReplyError extends Error {
  constructor(readonly code: TypedReplyErrorCode) {
    super(MESSAGES[code]);
    this.name = 'TypedReplyError';
  }
}

export interface TypedReply {
  ticket: string;
  consultationId: number;
  /** 選んだ選択肢の番号。選択肢を選ばずに方針として渡す返答では無い */
  option?: number;
  shown?: { text: string; consequence: string };
  /** answerTicket に渡す、プログラムが組んだ返答 */
  text: string;
}

export class TypedReplyStore {
  private readonly entries = new Map<
    string,
    TypedReply & { createdAt: number }
  >();

  constructor(private readonly now: () => number = Date.now) {}

  /** 同じチケットの前の返答は捨てる（送れるのは、そのチケットで最後に振り分けたものだけ） */
  put(reply: TypedReply): string {
    this.prune();
    for (const [id, e] of this.entries)
      if (e.ticket === reply.ticket) this.entries.delete(id);
    const id = randomUUID();
    this.entries.set(id, { ...reply, createdAt: this.now() });
    while (this.entries.size > TYPED_REPLY_MAX)
      this.entries.delete(this.entries.keys().next().value as string);
    return id;
  }

  /** 1 回だけ取り出す。期限切れ、使用済み、別のチケットの id は unavailable */
  take(id: string, ticket: string): TypedReply {
    this.prune();
    const e = this.entries.get(id);
    if (!e || e.ticket !== ticket) throw new TypedReplyError('unavailable');
    this.entries.delete(id);
    return {
      ticket: e.ticket,
      consultationId: e.consultationId,
      ...(e.option !== undefined ? { option: e.option } : {}),
      ...(e.shown ? { shown: e.shown } : {}),
      text: e.text,
    };
  }

  /** 取り消し。無い id は何もしない（取り消しを 2 回押しても、期限が切れていても、失敗にしない） */
  discard(id: string, ticket: string): void {
    if (this.entries.get(id)?.ticket === ticket) this.entries.delete(id);
  }

  private prune(): void {
    const limit = this.now() - TYPED_REPLY_TTL_MS;
    for (const [id, e] of this.entries)
      if (e.createdAt <= limit) this.entries.delete(id);
  }
}
