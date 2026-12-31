import {
  CHAT_HISTORY_MAX_TURNS,
  type ChatMessage,
  type ChatTurn,
} from '../shared/chat';
import type { ChatProposal } from '../shared/route-change';

/**
 * 会話の記録（DOM に依存しない）。履歴、畳んだ相談、分身の一言と、相談が会話に現れた位置を持つ。
 * 何をしているか（phase）と文の流れは reply-flow.ts が持ち、ここは並びだけを扱う
 */

export type Mark = 'judgement' | 'gate';

/**
 * 文を打った場所（入力欄のある 3 つの画面）。数える行と「取り消す」は、打った場所の入力の真上だけに出し、
 * 渡せるのは、その場所のその行が見えているあいだだけ。ほかの場所へ引き継がない
 */
export type Place = 'home' | 'pane' | 'review';

export interface ReplyTarget {
  /** どの相談か。チケットの id と確認のコメントの id から作る（まとめた相談は全件）。変わったら別の相談 */
  key: string;
  /** interpretReply と sendTypedReply を向けるチケット（まとめた相談は先頭） */
  ticketId: string;
  consultationId: number;
  /** 2 件以上をまとめた相談。文では答えを選ばせない */
  bundle: boolean;
  /** 閉じた PR について聞いている相談。打った文は、マージの返答として振り分けない。optionTexts は、残っている（選べない）選択肢の文 */
  closedPr?: { optionTexts: string[] };
  title: string;
  mark: Mark;
}

/** 分身の一言に付く、「この文をそのまま方針として渡す」ための控え */
export interface DirectionOffer {
  text: string;
  target: ReplyTarget;
  /** 文を打った場所。渡せるのは、そこが見えているあいだだけ */
  place: Place;
  /** 画面にすでにある、本人の文の行（無ければ、渡すときに足す） */
  owner?: ChatEntry;
}

export interface ChatEntry {
  kind: 'chat';
  message: ChatMessage;
  /** 画面にだけある一言（受け取った内容、案内）。「分身に聞く」の履歴には入れない */
  local: boolean;
  /** あれば、この一言に「この文をそのまま方針として渡す」を付ける */
  direction?: DirectionOffer;
}

export type Entry =
  | ChatEntry
  | { kind: 'done'; mark: Mark; title: string; said: string };

/** history は、保存してあった会話を読み込んだとき（読んでいる位置を動かさない）。draft は、入力欄に戻す文が変わったとき */
export type FlowChange =
  | 'entries'
  | 'sent'
  | 'history'
  | 'phase'
  | 'tick'
  | 'draft'
  | 'preview';

export interface ConversationLog {
  entries(): readonly Entry[];
  subscribe(listener: (change: FlowChange) => void): () => void;
  emit(change: FlowChange): void;
  chat(role: ChatMessage['role'], text: string, local: boolean): ChatEntry;
  push<T extends Entry>(entry: T): T;
  replace(from: Entry, to: Entry): void;
  retract(entry: Entry): void;
  say(text: string, direction?: DirectionOffer): void;
  /** 答えた相談を、会話のその相談があった場所で 1 行に畳む */
  collapse(key: string, done: Extract<Entry, { kind: 'done' }>): void;
  /** その相談が会話に現れた位置（そのあとの発言は、相談の後ろに並ぶ） */
  anchor(key: string): number;
  loadHistory(saved: ChatMessage[]): void;
  /** 「分身に聞く」へ送る履歴。会話に出ているが、core の履歴には無い一言は入れない */
  history(): ChatTurn[];
  updateProposal(id: string, next: ChatProposal): void;
}

export function createConversationLog(now: () => Date): ConversationLog {
  let entries: readonly Entry[] = [];
  const anchors = new Map<string, number>();
  const listeners = new Set<(change: FlowChange) => void>();

  const emit = (change: FlowChange) => {
    for (const l of listeners) l(change);
  };
  const set = (next: readonly Entry[], change: FlowChange = 'entries') => {
    entries = next;
    emit(change);
  };
  const chat = (
    role: ChatMessage['role'],
    text: string,
    local: boolean,
  ): ChatEntry => ({
    kind: 'chat',
    message: { role, text, at: now().toISOString() },
    local,
  });
  const push = <T extends Entry>(entry: T): T => {
    set(
      [...entries, entry],
      entry.kind === 'chat' && entry.message.role === 'user'
        ? 'sent'
        : 'entries',
    );
    return entry;
  };

  return {
    entries: () => entries,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    emit,
    chat,
    push,
    replace: (from, to) => set(entries.map((e) => (e === from ? to : e))),
    retract: (entry) => set(entries.filter((e) => e !== entry)),
    say(text, direction) {
      push({
        ...chat('assistant', text, true),
        ...(direction ? { direction } : {}),
      });
    },
    collapse(key, done) {
      const at = anchors.get(key) ?? entries.length;
      anchors.delete(key);
      for (const [k, v] of anchors) if (v >= at) anchors.set(k, v + 1);
      set([...entries.slice(0, at), done, ...entries.slice(at)]);
    },
    anchor(key) {
      const known = anchors.get(key);
      if (known !== undefined) return known;
      anchors.set(key, entries.length);
      return entries.length;
    },
    loadHistory(saved) {
      for (const [k, v] of anchors) anchors.set(k, v + saved.length);
      set(
        [
          ...saved.map((m): Entry => ({
            kind: 'chat',
            message: m,
            local: false,
          })),
          ...entries,
        ],
        'history',
      );
    },
    history: () =>
      entries
        .flatMap((e) => (e.kind === 'chat' && !e.local ? [e.message] : []))
        .slice(-CHAT_HISTORY_MAX_TURNS)
        .map(({ role, text }) => ({ role, text })),
    updateProposal(id, next) {
      set(
        entries.map((e) =>
          e.kind === 'chat' && e.message.proposal?.id === id
            ? { ...e, message: { ...e.message, proposal: next } }
            : e,
        ),
      );
    },
  };
}
