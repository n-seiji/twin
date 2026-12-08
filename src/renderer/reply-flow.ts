import {
  CHAT_HISTORY_MAX_TURNS,
  type ChatMessage,
  type ChatTurn,
} from '../shared/chat';
import type { ChatProposal } from '../shared/route-change';
import type { ReplyInterpretation } from '../shared/reply';
import { errorText } from './dom';

/**
 * ホームとダイヤの面で共有する「文で答える」流れ（DOM に依存しない）。
 * 打った文 → interpretReply → 受け取った内容を見せる → 5 秒のあいだ取り消せる → sendTypedReply。
 * 打った文の返答は、answerTicket には渡さない（送れるのは、core が預かった返答の id だけ）。
 * 会話（履歴、畳んだ相談、分身の一言）と、いま何をしているか（phase）もここに持つので、描き直しでは失われない
 */

export const COUNTDOWN_SECONDS = 5;

export const CANCELED_LINE = '取り消しました';
export const COUNTDOWN_REFUSAL =
  '渡す前の返答があります。取り消してから、打ち直してください';
export const UNDERNEATH_LINE =
  '打っているあいだに相談が変わりました。読み直します';
export const CHANGED_UNDERNEATH_LINE = '相談が変わったので、渡すのをやめました';
export const STALE_LINE = 'この相談はもう変わっています。読み直します';
export const BUNDLE_LINE =
  'まとめた相談は、文では選べません。ボタンで答えるか、「1 件ずつ答える」で分けてから答えてください';

/** 取り消しの言葉。「やめておくのはどう？」のような、ほかの意味の文は取り消しにしない */
const CANCEL_WORDS = /^(取り消して|やめて)[。.!！]*$/;
export const isCancelWords = (text: string): boolean =>
  CANCEL_WORDS.test(text.trim());

export type Mark = 'judgement' | 'gate';

export interface ReplyTarget {
  /** どの相談か。チケットの id と確認のコメントの id から作る（まとめた相談は全件）。変わったら別の相談 */
  key: string;
  /** interpretReply と sendTypedReply を向けるチケット（まとめた相談は先頭） */
  ticketId: string;
  consultationId: number;
  /** 2 件以上をまとめた相談。文では答えを選ばせない */
  bundle: boolean;
  title: string;
  mark: Mark;
}

export type Entry =
  | {
      kind: 'chat';
      message: ChatMessage;
      /** 画面にだけある一言（受け取った内容、案内）。「分身に聞く」の履歴には入れない */
      local: boolean;
    }
  | { kind: 'done'; mark: Mark; title: string; said: string };

export type Phase =
  | { kind: 'idle' }
  | { kind: 'busy'; what: 'interpreting' | 'asking' | 'sending' }
  | { kind: 'countdown'; secondsLeft: number; key: string };

export interface FlowState {
  entries: readonly Entry[];
  phase: Phase;
}

/** history は、保存してあった会話を読み込んだとき（読んでいる位置を動かさない） */
export type FlowChange = 'entries' | 'history' | 'phase' | 'tick';

export interface FlowApi {
  interpretReply(
    id: string,
    consultationId: number,
    text: string,
  ): Promise<ReplyInterpretation>;
  sendTypedReply(id: string, interpretationId: string): Promise<unknown>;
  cancelTypedReply(id: string, interpretationId: string): Promise<void>;
  askTwin(question: string, history: ChatTurn[]): Promise<ChatMessage>;
}

export interface FlowHost {
  /** 画面が、まだその相談を出しているか */
  isCurrent(key: string): boolean;
  /** 「あとで」: 相談の列の後ろへ */
  later(target: ReplyTarget): void;
  /** 相談を読み直す（変わっていた、送れなかった） */
  reload(target: ReplyTarget): void;
  /** 返答を渡した。一覧を読み直す */
  answered(target: ReplyTarget): void;
}

export interface Forced {
  /** 確認の文面が書き換わっていて、どの選択肢も文では選べない */
  all: boolean;
  /** 文では選べないと返ってきた選択肢の番号（画面の判定と食い違ったときに、ボタンを足す） */
  options: ReadonlySet<number>;
}

const NOTHING_FORCED: Forced = { all: false, options: new Set() };

export interface ReplyFlow {
  state(): FlowState;
  subscribe(listener: (change: FlowChange) => void): () => void;
  /** restore が true なら、打った文は入力に残す */
  submit(
    text: string,
    target: ReplyTarget | undefined,
  ): Promise<{ restore: boolean }>;
  cancel(): Promise<void>;
  /** 画面の相談が変わったかを見直す（数えている最中なら、捨てる） */
  recheck(): void;
  loadHistory(saved: ChatMessage[]): void;
  /** 分身の一言を足す（画面にだけ。履歴には入れない） */
  say(text: string): void;
  /** その相談が会話に現れた位置（そのあとの発言は、相談の後ろに並ぶ） */
  anchor(key: string): number;
  forced(key: string): Forced;
  updateProposal(id: string, next: ChatProposal): void;
}

interface Held {
  target: ReplyTarget;
  interpretationId: string;
  understood: string;
  secondsLeft: number;
  timer: ReturnType<typeof setTimeout>;
}

const COUNTDOWN_TICK_MS = 1000;

export function createReplyFlow(
  api: FlowApi,
  host: FlowHost,
  now: () => Date = () => new Date(),
): ReplyFlow {
  let entries: Entry[] = [];
  let phase: Phase = { kind: 'idle' };
  let held: Held | undefined;
  const anchors = new Map<string, number>();
  const forcedBy = new Map<string, Forced>();
  const listeners = new Set<(change: FlowChange) => void>();

  const emit = (change: FlowChange) => {
    for (const l of listeners) l(change);
  };
  const setPhase = (next: Phase, change: FlowChange = 'phase') => {
    phase = next;
    emit(change);
  };
  const setEntries = (next: Entry[], change: FlowChange = 'entries') => {
    entries = next;
    emit(change);
  };
  const chat = (
    role: ChatMessage['role'],
    text: string,
    local: boolean,
  ): Entry => ({
    kind: 'chat',
    message: { role, text, at: now().toISOString() },
    local,
  });
  const push = (entry: Entry) => setEntries([...entries, entry]);
  const say = (text: string) => push(chat('assistant', text, true));
  const retract = (entry: Entry) =>
    setEntries(entries.filter((e) => e !== entry));
  const forceOption = (key: string, option: number) => {
    const f = forcedBy.get(key) ?? NOTHING_FORCED;
    forcedBy.set(key, { ...f, options: new Set([...f.options, option]) });
  };

  /** 「分身に聞く」へ送る履歴。会話に出ているが、core の履歴には無い一言は入れない */
  const history = (): ChatTurn[] =>
    entries
      .flatMap((e) => (e.kind === 'chat' && !e.local ? [e.message] : []))
      .slice(-CHAT_HISTORY_MAX_TURNS)
      .map(({ role, text }) => ({ role, text }));

  /** 文を「分身に聞く」に送り、答えを会話に載せる。owner は、その文を出している会話の行 */
  async function ask(
    text: string,
    owner: Entry & { kind: 'chat' },
    turns: ChatTurn[],
  ): Promise<{ restore: boolean }> {
    setPhase({ kind: 'busy', what: 'asking' });
    try {
      const reply = await api.askTwin(text, turns);
      const asked: Entry = { ...owner, local: false };
      setEntries([
        ...entries.map((e) => (e === owner ? asked : e)),
        { kind: 'chat', message: reply, local: false },
      ]);
      return { restore: false };
    } catch (e) {
      retract(owner);
      say(errorText(e));
      return { restore: true };
    } finally {
      setPhase({ kind: 'idle' });
    }
  }

  async function discard(t: ReplyTarget, interpretationId: string) {
    try {
      await api.cancelTypedReply(t.ticketId, interpretationId);
    } catch (e) {
      // 捨てられなくても、預かった返答は 10 分で切れる。理由は残す
      console.error('[twin] 預かった返答を捨てられませんでした', e);
    }
  }

  async function cancelHeld(line: string) {
    const h = held;
    if (!h) return;
    clearTimeout(h.timer);
    held = undefined;
    setPhase({ kind: 'idle' });
    say(line);
    await discard(h.target, h.interpretationId);
  }

  /** 答えた相談を、会話のその相談があった場所で 1 行に畳む */
  function collapse(h: Held) {
    const at = anchors.get(h.target.key) ?? entries.length;
    anchors.delete(h.target.key);
    for (const [k, v] of anchors) if (v >= at) anchors.set(k, v + 1);
    const done: Entry = {
      kind: 'done',
      mark: h.target.mark,
      title: h.target.title,
      said: h.understood,
    };
    setEntries([...entries.slice(0, at), done, ...entries.slice(at)]);
  }

  async function sendHeld(h: Held) {
    held = undefined;
    if (!host.isCurrent(h.target.key)) {
      setPhase({ kind: 'idle' });
      say(CHANGED_UNDERNEATH_LINE);
      await discard(h.target, h.interpretationId);
      return;
    }
    setPhase({ kind: 'busy', what: 'sending' });
    try {
      await api.sendTypedReply(h.target.ticketId, h.interpretationId);
      collapse(h);
      host.answered(h.target);
    } catch (e) {
      say(errorText(e));
      host.reload(h.target);
    } finally {
      setPhase({ kind: 'idle' });
    }
  }

  function schedule(h: Held) {
    h.timer = setTimeout(() => {
      if (held !== h) return;
      h.secondsLeft -= 1;
      if (h.secondsLeft > 0) {
        setPhase(
          { kind: 'countdown', secondsLeft: h.secondsLeft, key: h.target.key },
          'tick',
        );
        schedule(h);
      } else void sendHeld(h);
    }, COUNTDOWN_TICK_MS);
  }

  function startCountdown(
    target: ReplyTarget,
    reply: Extract<ReplyInterpretation, { kind: 'answer' | 'direction' }>,
  ) {
    say(reply.understood);
    const h: Held = {
      target,
      interpretationId: reply.interpretationId,
      understood: reply.understood,
      secondsLeft: COUNTDOWN_SECONDS,
      timer: undefined as never,
    };
    held = h;
    setPhase({
      kind: 'countdown',
      secondsLeft: h.secondsLeft,
      key: target.key,
    });
    schedule(h);
  }

  /** interpretReply の結果ごとの動き。返すのは、打った文を入力に戻すか */
  async function apply(
    r: ReplyInterpretation,
    text: string,
    target: ReplyTarget,
    owner: Entry & { kind: 'chat' },
  ): Promise<{ restore: boolean }> {
    switch (r.kind) {
      case 'stale':
        retract(owner);
        say(STALE_LINE);
        host.reload(target);
        return { restore: true };
      case 'changed':
        retract(owner);
        forcedBy.set(target.key, { all: true, options: new Set() });
        say(r.notice);
        host.reload(target);
        return { restore: true };
      case 'answer':
      case 'direction':
        // まとめた相談の答えは、1 件ずつの確認（checkSend）を通すボタンだけで送る
        if (target.bundle) {
          say(BUNDLE_LINE);
          await discard(target, r.interpretationId);
        } else startCountdown(target, r);
        return { restore: false };
      case 'needs_button':
        forceOption(target.key, r.option);
        say(r.notice);
        return { restore: false };
      case 'later':
        say(r.understood);
        host.later(target);
        return { restore: false };
      case 'question':
      case 'procedure':
        return ask(text, owner, history());
      case 'unclear':
        say(r.question);
        return { restore: false };
    }
  }

  async function interpret(
    text: string,
    target: ReplyTarget,
  ): Promise<{ restore: boolean }> {
    const owner = chat('user', text, true) as Entry & { kind: 'chat' };
    push(owner);
    setPhase({ kind: 'busy', what: 'interpreting' });
    let r: ReplyInterpretation;
    try {
      r = await api.interpretReply(
        target.ticketId,
        target.consultationId,
        text,
      );
    } catch (e) {
      retract(owner);
      say(errorText(e));
      setPhase({ kind: 'idle' });
      return { restore: true };
    }
    // 振り分けを待っているあいだに、相談が変わっていたら、その答えは使わない
    if (!host.isCurrent(target.key)) {
      if (r.kind === 'answer' || r.kind === 'direction')
        await discard(target, r.interpretationId);
      retract(owner);
      say(UNDERNEATH_LINE);
      host.reload(target);
      setPhase({ kind: 'idle' });
      return { restore: true };
    }
    setPhase({ kind: 'idle' });
    return apply(r, text, target, owner);
  }

  return {
    state: () => ({ entries, phase }),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async submit(text, target) {
      if (phase.kind === 'busy') return { restore: true };
      if (held) {
        if (!isCancelWords(text)) {
          say(COUNTDOWN_REFUSAL);
          return { restore: true };
        }
        push(chat('user', text, true));
        await cancelHeld(CANCELED_LINE);
        return { restore: false };
      }
      if (!target) {
        const owner = chat('user', text, false) as Entry & { kind: 'chat' };
        const turns = history();
        push(owner);
        return ask(text, owner, turns);
      }
      return interpret(text, target);
    },
    cancel: () => cancelHeld(CANCELED_LINE),
    recheck() {
      if (held && !host.isCurrent(held.target.key))
        void cancelHeld(CHANGED_UNDERNEATH_LINE);
    },
    loadHistory(saved) {
      for (const [k, v] of anchors) anchors.set(k, v + saved.length);
      setEntries(
        [
          ...saved.map(
            (m): Entry => ({ kind: 'chat', message: m, local: false }),
          ),
          ...entries,
        ],
        'history',
      );
    },
    say,
    anchor(key) {
      const known = anchors.get(key);
      if (known !== undefined) return known;
      anchors.set(key, entries.length);
      return entries.length;
    },
    forced: (key) => forcedBy.get(key) ?? NOTHING_FORCED,
    updateProposal(id, next) {
      setEntries(
        entries.map((e) =>
          e.kind === 'chat' && e.message.proposal?.id === id
            ? { ...e, message: { ...e.message, proposal: next } }
            : e,
        ),
      );
    },
  };
}
