import type { ChatProposal } from './route-change';
import type { Ticket } from './types';

/**
 * ホームの「分身に聞く」で使う型と、境界の検証、答えの中のチケット番号の読み取り。
 * Node にも DOM にも依存しない（core と renderer の両方が使う）。
 * 答えはモデルの出力なので、ここで読むのは `#12` の形だけで、コマンドとしては何も読まない
 */

export interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
  /** ISO 8601 */
  at: string;
  /** 手順の変更のカード（分身の答えだけ）。core が検証した値で、会話と一緒に保存する */
  proposal?: ChatProposal;
}

/** 質問と一緒に送る、この会話のこれまでのやり取り（時刻は送らない） */
export type ChatTurn = Pick<ChatMessage, 'role' | 'text'>;

export const CHAT_QUESTION_MAX_CHARS = 1000;
export const CHAT_HISTORY_MAX_TURNS = 10;
export const CHAT_TURN_MAX_CHARS = 4000;

export interface ChatRequest {
  question: string;
  history: ChatTurn[];
}

/** RPC の境界で、質問と履歴の型と大きさを確かめる。違えば、直し方が分かる文で断る */
export function parseChatRequest(
  question: unknown,
  history: unknown,
): ChatRequest {
  if (typeof question !== 'string' || !question.trim())
    throw new Error('質問を入力してください');
  if ([...question].length > CHAT_QUESTION_MAX_CHARS)
    throw new Error(
      `質問は ${CHAT_QUESTION_MAX_CHARS} 文字までです（${[...question].length} 文字ありました）`,
    );
  if (history === undefined) history = [];
  if (!Array.isArray(history))
    throw new Error('会話の履歴の形が違います（配列ではありません）');
  if (history.length > CHAT_HISTORY_MAX_TURNS)
    throw new Error(
      `会話の履歴は ${CHAT_HISTORY_MAX_TURNS} 件までです（${history.length} 件ありました）`,
    );
  const turns = history.map((t: unknown): ChatTurn => {
    const r = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>;
    if (
      (r.role !== 'user' && r.role !== 'assistant') ||
      typeof r.text !== 'string'
    )
      throw new Error('会話の履歴の形が違います（role か text が不正です）');
    if ([...r.text].length > CHAT_TURN_MAX_CHARS)
      throw new Error(
        `会話の履歴の 1 件は ${CHAT_TURN_MAX_CHARS} 文字までです`,
      );
    return { role: r.role, text: r.text };
  });
  return { question: question.trim(), history: turns };
}

// `owner/repo#12` か `#12`。直前が単語の文字なら、別の語の一部なので読まない
const REF = /(?<![\w/.-])(?:([\w.-]+\/[\w.-]+))?#(\d+)(?!\w)/g;

/** 文の中の参照を、知っているチケットに当てる。当たらないものは、空のまま返す */
function refsIn(
  text: string,
  tickets: Ticket[],
): { index: number; length: number; matches: Ticket[] }[] {
  return [...text.matchAll(REF)].map((m) => {
    const repo = m[1];
    const number = Number(m[2]);
    return {
      index: m.index,
      length: m[0].length,
      matches: tickets.filter(
        (t) => t.number === number && (repo === undefined || t.repo === repo),
      ),
    };
  });
}

/** 文が触れているチケット（`#12` は、同じ番号の知っているチケットをすべて）。出てきた順で、重ねない */
export function mentionedTickets(text: string, tickets: Ticket[]): Ticket[] {
  const found = new Map<string, Ticket>();
  for (const r of refsIn(text, tickets))
    for (const t of r.matches) if (!found.has(t.id)) found.set(t.id, t);
  return [...found.values()];
}

export type ChatSegment = { text: string } | { ref: string; id: string };

/**
 * 答えを、文字とチケットへの参照に分ける。参照にするのは、知っているチケットに 1 つだけ当たるものだけ
 * （複数の repo に同じ番号があるときは、どれか分からないので文字のまま）
 */
export function splitTicketRefs(
  text: string,
  tickets: Ticket[],
): ChatSegment[] {
  const out: ChatSegment[] = [];
  let at = 0;
  for (const r of refsIn(text, tickets)) {
    const [only, ...rest] = r.matches;
    if (!only || rest.length) continue;
    if (r.index > at) out.push({ text: text.slice(at, r.index) });
    out.push({ ref: text.slice(r.index, r.index + r.length), id: only.id });
    at = r.index + r.length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}
