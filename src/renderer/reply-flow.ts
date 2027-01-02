import { CORE_STOPPED } from '../shared/types';
import type { ChatMessage, ChatTurn } from '../shared/chat';
import type { ReplyInterpretation } from '../shared/reply';
import type { ChatProposal } from '../shared/route-change';
import {
  createConversationLog,
  type ChatEntry,
  type ConversationLog,
  type Entry,
  type FlowChange,
  type Place,
  type ReplyTarget,
} from './conversation-log';
import { isChoiceText } from './closed-pr';
import { SEND_WAIT_NOTE } from './dictation';
import { errorText } from './dom';

export type {
  ChatEntry,
  DirectionOffer,
  Entry,
  FlowChange,
  Mark,
  Place,
  ReplyTarget,
} from './conversation-log';

/**
 * ホームとチケットの面で共有する「文で答える」流れ（DOM に依存しない）。
 * 打った文 → interpretReply → 受け取った内容を見せる → 5 秒のあいだ取り消せる → sendTypedReply。
 * 打った文の返答は、answerTicket には渡さない（送れるのは、core が預かった返答の id だけ）。
 * 渡せるのは、文を打った場所で、数える行と「取り消す」が見えているあいだだけ。そこを離れたら（別の画面、別のチケット、設定、画面を閉じる）、
 * 渡さずに捨てて、文を元の所（入力、「PR を見る」の指摘）に戻す。別の場所には引き継がない。
 * 会話（履歴、畳んだ相談、分身の一言）は conversation-log.ts が持つ。ここは、いま何をしているか（phase）と、入力の下書き
 */

export const COUNTDOWN_SECONDS = 5;

export const CANCELED_LINE = '取り消しました';
export const COUNTDOWN_REFUSAL =
  '渡す前の返答があります。取り消してから、打ち直してください';
export const UNDERNEATH_LINE =
  '打っているあいだに相談が変わりました。読み直します。打った文は入力に戻しました';
const LEFT_REASON = '相談が見えなくなったので、渡すのをやめました。';
const KEPT_LINE = '指摘は「PR を見る」の一覧に残っています';
export const LEFT_LINE = LEFT_REASON + '打った文は入力に戻しました';
export const STALE_LINE = 'この相談はもう変わっています。読み直します';
export const CLOSED_PR_LINE =
  'この PR は閉じているので、マージの返答としては送りません。チケットをどうするかは、上の「完了にして閉じる」などのボタンで選んでください';
export const BUNDLE_LINE =
  'まとめた相談には、文では答えられません。「1 件ずつ答える」で分けてから答えてください';

/** 取り消しの言葉。「やめておくのはどう？」のような、ほかの意味の文は取り消しにしない */
const CANCEL_WORDS = /^(取り消して|やめて)[。.!！]*$/;
export const isCancelWords = (text: string): boolean =>
  CANCEL_WORDS.test(text.trim());

/**
 * key は、その動きが向いている相談（相談が無いときの質問は空）。place は、文を打った場所。
 * その場所の入力の真上にだけ、動きを見せる（understood は、数えている返答の、分身が受け取った内容）
 */
export type Phase =
  | { kind: 'idle' }
  | {
      kind: 'busy';
      what: 'interpreting' | 'asking' | 'sending';
      key: string;
      place: Place;
    }
  | {
      kind: 'countdown';
      secondsLeft: number;
      key: string;
      place: Place;
      understood: string;
    };

/** 文を渡すときの、打った場所と、戻し方 */
export interface Origin {
  option?: { number: number; text: string; consequence: string };
  place: Place;
  /**
   * 渡せなかった文を、入力の下書きに戻さない（文の元が別の所に残っている。「PR を見る」の指摘は、一覧に残してある）。
   * 戻すと、同じ指摘が、一覧と返答の下書きの両方に出て二重になる
   */
  keep?: boolean;
  /** 同じ相談でも、指摘の文を作ってから解釈を待つ間に差分の版が変わりうる。 */
  isCurrent?: () => boolean;
}

export interface FlowState {
  preview?: string;
  entries: readonly Entry[];
  phase: Phase;
}

export interface FlowApi {
  interpretReply(
    id: string,
    consultationId: number,
    text: string,
    direction?: boolean,
  ): Promise<ReplyInterpretation>;
  sendTypedReply(id: string, interpretationId: string): Promise<unknown>;
  cancelTypedReply(id: string, interpretationId: string): Promise<void>;
  askTwin(
    question: string,
    history: ChatTurn[],
    onPreview: (text: string) => void,
  ): Promise<ChatMessage>;
}

export interface FlowHost {
  /**
   * その場所で、その相談の入力と、数える行が、いま見えているか（画面が出ていて、ウィンドウが見えていて、入力が画面の中にある）。
   * 見えていないあいだ、または分からないときは、渡さない
   */
  isShown(key: string, place: Place): boolean;
  /** 「あとで」: 相談の列の後ろへ */
  later(target: ReplyTarget): void;
  /** 相談を読み直す（変わっていた、送れなかった） */
  reload(target: ReplyTarget): void;
  /** 返答を渡した（text は、渡した打った文）。相談を一覧から外す */
  answered(target: ReplyTarget, text: string): void;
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
  canRefreshPane(): boolean;
  subscribe(listener: (change: FlowChange) => void): () => void;
  /** 渡せなかった文は、下書き（draft）に戻る */
  submit(
    text: string,
    target: ReplyTarget | undefined,
    origin: Origin,
  ): Promise<void>;
  cancel(): Promise<void>;
  /** 画面から離れる、「あとで」を押す。数えている最中なら、渡さずに捨てる */
  leave(): void;
  /** 画面の相談が変わったかを見直す（数えている最中なら、捨てる） */
  recheck(): void;
  /** 分身の一言の「この文をそのまま方針として渡す」 */
  direct(from: ChatEntry): Promise<void>;
  /**
   * 声の入力が動いている欄（source）の印。1 つでも立っているあいだは、入力の submit と direct を断る（下書きは消さない）。
   * 送ると、先に打った文だけが渡り、あとから文字になった結果が空の欄に残る。欄は複数あるので、欄ごとに数える
   */
  setDictating(source: { check(): void }, on: boolean): void;
  /** その場所で、その相談が、いま見えているか */
  shown(key: string, place: Place): boolean;
  /** 入力の下書き。相談ごと（相談が無いときは空の鍵）に持つので、ホームと面で同じ相談なら同じ文になる */
  draft(key: string): string;
  setDraft(key: string, text: string): void;
  /** 相談の中身を読み込めたとき、読み込んでいるあいだ（空の鍵）に入れた文を、その相談の下書きに移す（入力欄は 1 つ）。移す先に文があれば、何もしない */
  carryDraft(from: string, to: string): void;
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
  origin: Origin;
  /** 打った文。渡せなかったときに戻す */
  text: string;
  interpretationId: string;
  understood: string;
  secondsLeft: number;
  timer: ReturnType<typeof setTimeout>;
}

const COUNTDOWN_TICK_MS = 1000;
/** 同じ文が 2 回聞き返されたら、そのまま方針として渡せるようにする */
const UNCLEAR_BEFORE_OFFER = 2;

interface Ctx {
  preview?: string;
  api: FlowApi;
  host: FlowHost;
  log: ConversationLog;
  drafts: Map<string, string>;
  forcedBy: Map<string, Forced>;
  unclear: Map<string, number>;
  phase: Phase;
  held: Held | undefined;
  dictating: Set<{ check(): void }>;
}

type Typed = Extract<ReplyInterpretation, { kind: 'answer' | 'direction' }>;

function setPhase(ctx: Ctx, next: Phase, change: FlowChange = 'phase') {
  ctx.phase = next;
  ctx.log.emit(change);
}

/** 渡せなかった文を、入力の下書きに戻す（その間に打ち足していたら、その前に） */
function restoreDraft(ctx: Ctx, key: string, text: string, origin: Origin) {
  if (origin.option || origin.keep) return;
  const now = ctx.drafts.get(key);
  ctx.drafts.set(key, now ? `${text}\n${now}` : text);
  ctx.log.emit('draft');
}

function clearDraft(ctx: Ctx, key: string) {
  if (!ctx.drafts.delete(key)) return;
  ctx.log.emit('draft');
}

async function discard(ctx: Ctx, t: ReplyTarget, interpretationId: string) {
  try {
    await ctx.api.cancelTypedReply(t.ticketId, interpretationId);
  } catch (e) {
    // 捨てられなくても、預かった返答は 10 分で切れる。理由は残す
    console.error('[twin] 預かった返答を捨てられませんでした', e);
  }
}

async function cancelHeld(ctx: Ctx, reason: 'leave' | 'cancel') {
  const h = ctx.held;
  if (!h) return;
  clearTimeout(h.timer);
  ctx.held = undefined;
  setPhase(ctx, { kind: 'idle' });
  if (h.origin.option)
    ctx.log.say(reason === 'leave' ? LEFT_REASON : CANCELED_LINE);
  else if (reason === 'leave')
    ctx.log.say(h.origin.keep ? LEFT_REASON + KEPT_LINE : LEFT_LINE);
  else
    ctx.log.say(
      h.origin.keep ? CANCELED_LINE + '。' + KEPT_LINE : CANCELED_LINE,
    );
  restoreDraft(ctx, h.target.key, h.text, h.origin);
  await discard(ctx, h.target, h.interpretationId);
}

async function sendHeld(ctx: Ctx, h: Held) {
  const { target } = h;
  if (!ctx.host.isShown(target.key, h.origin.place))
    return cancelHeld(ctx, 'leave');
  ctx.held = undefined;
  setPhase(ctx, {
    kind: 'busy',
    what: 'sending',
    key: target.key,
    place: h.origin.place,
  });
  try {
    await ctx.api.sendTypedReply(target.ticketId, h.interpretationId);
    ctx.log.collapse(target.key, {
      kind: 'done',
      mark: target.mark,
      title: target.title,
      said: h.understood,
    });
    ctx.host.answered(target, h.text);
  } catch (e) {
    const message = errorText(e);
    ctx.log.say(message);
    restoreDraft(ctx, target.key, h.text, h.origin);
    // core が止まると再取得も再送もできない。下書きの宛先になる相談を残す。
    if (message.endsWith(CORE_STOPPED)) return;
    // 取り出せなかった返答が残らないように、捨てる
    await discard(ctx, target, h.interpretationId);
    ctx.host.reload(target);
  } finally {
    setPhase(ctx, { kind: 'idle' });
  }
}

const countdownPhase = (h: Held): Phase => ({
  kind: 'countdown',
  secondsLeft: h.secondsLeft,
  key: h.target.key,
  place: h.origin.place,
  understood: h.understood,
});

function schedule(ctx: Ctx, h: Held) {
  h.timer = setTimeout(() => {
    if (ctx.held !== h) return;
    // 数えているあいだに見えなくなった（設定の画面を開いた、など）ら、数えるのをやめる。見えない所で渡さない
    if (!ctx.host.isShown(h.target.key, h.origin.place)) {
      void cancelHeld(ctx, 'leave');
      return;
    }
    h.secondsLeft -= 1;
    if (h.secondsLeft > 0) {
      setPhase(ctx, countdownPhase(h), 'tick');
      schedule(ctx, h);
    } else void sendHeld(ctx, h);
  }, COUNTDOWN_TICK_MS);
}

function startCountdown(
  ctx: Ctx,
  target: ReplyTarget,
  origin: Origin,
  text: string,
  reply: Typed,
) {
  ctx.log.say(reply.understood);
  const h: Held = {
    target,
    origin,
    text,
    interpretationId: reply.interpretationId,
    understood: reply.understood,
    secondsLeft: COUNTDOWN_SECONDS,
    timer: undefined as never,
  };
  ctx.held = h;
  setPhase(ctx, countdownPhase(h));
  schedule(ctx, h);
}

/** 文を「分身に聞く」に送り、答えを会話に載せる。owner は、その文を出している会話の行 */
async function ask(
  ctx: Ctx,
  key: string,
  origin: Origin,
  text: string,
  owner: ChatEntry,
  turns: ChatTurn[],
) {
  setPhase(ctx, { kind: 'busy', what: 'asking', key, place: origin.place });
  try {
    const reply = await ctx.api.askTwin(text, turns, (value) => {
      ctx.preview = value;
      ctx.log.emit('preview');
    });
    ctx.log.replace(owner, { ...owner, local: false });
    ctx.preview = undefined;
    ctx.log.push({ kind: 'chat', message: reply, local: false });
  } catch (e) {
    ctx.preview = undefined;
    ctx.log.retract(owner);
    ctx.log.say(errorText(e));
    restoreDraft(ctx, key, text, origin);
  } finally {
    setPhase(ctx, { kind: 'idle' });
  }
}

/** 聞き返しが、同じ文で 2 回続いたら、そのまま方針として渡す道を付ける */
function sayUnclear(
  ctx: Ctx,
  question: string,
  text: string,
  target: ReplyTarget,
  place: Place,
  owner: ChatEntry,
  asDirection: boolean,
) {
  const seen = `${target.key}\n${text}`;
  const count = (ctx.unclear.get(seen) ?? 0) + 1;
  ctx.unclear.set(seen, count);
  ctx.log.say(
    question,
    !asDirection && count >= UNCLEAR_BEFORE_OFFER
      ? { text, target, place, owner }
      : undefined,
  );
}

/** interpretReply の結果ごとの動き */
async function apply(
  ctx: Ctx,
  r: ReplyInterpretation,
  text: string,
  target: ReplyTarget,
  origin: Origin,
  owner: ChatEntry,
  asDirection: boolean,
) {
  const { log } = ctx;
  switch (r.kind) {
    case 'stale':
      log.retract(owner);
      log.say(STALE_LINE);
      restoreDraft(ctx, target.key, text, origin);
      ctx.host.reload(target);
      return;
    case 'changed':
      log.retract(owner);
      ctx.forcedBy.set(target.key, { all: true, options: new Set() });
      log.say(r.notice);
      restoreDraft(ctx, target.key, text, origin);
      ctx.host.reload(target);
      return;
    case 'answer':
    case 'direction':
      // まとめた相談の答えは、1 件ずつの確認（checkSend）を通すボタンだけで送る
      if (target.bundle) {
        log.say(BUNDLE_LINE);
        restoreDraft(ctx, target.key, text, origin);
        await discard(ctx, target, r.interpretationId);
      } else startCountdown(ctx, target, origin, text, r);
      return;
    case 'needs_button': {
      const f = ctx.forcedBy.get(target.key) ?? NOTHING_FORCED;
      ctx.forcedBy.set(target.key, {
        ...f,
        options: new Set([...f.options, r.option]),
      });
      log.say(r.notice);
      return;
    }
    case 'later':
      log.say(r.understood);
      ctx.host.later(target);
      return;
    case 'question':
    case 'procedure':
      return ask(ctx, target.key, origin, text, owner, log.history());
    case 'unclear':
      restoreDraft(ctx, target.key, text, origin);
      return sayUnclear(
        ctx,
        r.question,
        text,
        target,
        origin.place,
        owner,
        asDirection || Boolean(origin.keep),
      );
  }
}

/**
 * 相談に向けた文を振り分ける。asDirection は、本人が「そのまま方針として渡す」を選んだとき（モデルは呼ばれない）。
 * 振り分けに失敗したら（モデルが使えないなど）、文を入力に戻し、そのまま方針として渡す道を付ける
 */
async function interpret(
  ctx: Ctx,
  text: string,
  target: ReplyTarget,
  origin: Origin,
  existing: ChatEntry | undefined,
  asDirection: boolean,
) {
  const owner =
    existing ??
    ctx.log.push(ctx.log.chat('user', origin.option?.text ?? text, true));
  setPhase(ctx, {
    kind: 'busy',
    what: 'interpreting',
    key: target.key,
    place: origin.place,
  });
  let r: ReplyInterpretation;
  try {
    r = asDirection
      ? await ctx.api.interpretReply(
          target.ticketId,
          target.consultationId,
          text,
          true,
        )
      : await ctx.api.interpretReply(
          target.ticketId,
          target.consultationId,
          text,
        );
  } catch (e) {
    ctx.log.retract(owner);
    ctx.log.say(
      errorText(e),
      // 指摘の文（keep）は、方針として渡し直しても、選んだ選択肢（直してほしい点）としては渡らないので、道を付けない
      asDirection || origin.keep || origin.option
        ? undefined
        : { text, target, place: origin.place },
    );
    restoreDraft(ctx, target.key, text, origin);
    setPhase(ctx, { kind: 'idle' });
    return;
  }
  // 振り分けを待っているあいだに、相談が見えなくなったり変わったりしていたら、その答えは使わない
  const pick = origin.option;
  const mismatch =
    pick &&
    r.kind !== 'needs_button' &&
    r.kind !== 'changed' &&
    r.kind !== 'stale' &&
    (r.kind !== 'answer' ||
      r.option !== pick.number ||
      r.optionLabel !== pick.text ||
      (r.consequence ?? '') !== pick.consequence);
  if (
    mismatch ||
    origin.isCurrent?.() === false ||
    !ctx.host.isShown(target.key, origin.place)
  ) {
    if (r.kind === 'answer' || r.kind === 'direction')
      await discard(ctx, target, r.interpretationId);
    ctx.log.retract(owner);
    ctx.log.say(
      origin.option
        ? mismatch
          ? STALE_LINE
          : LEFT_REASON
        : origin.keep
          ? '返答を渡さず、相談を読み直します。' + KEPT_LINE
          : UNDERNEATH_LINE,
    );
    restoreDraft(ctx, target.key, text, origin);
    ctx.host.reload(target);
    setPhase(ctx, { kind: 'idle' });
    return;
  }
  setPhase(ctx, { kind: 'idle' });
  await apply(ctx, r, text, target, origin, owner, asDirection);
}

async function submit(
  ctx: Ctx,
  text: string,
  target: ReplyTarget | undefined,
  origin: Origin,
) {
  const key = target?.key ?? '';
  if (ctx.phase.kind === 'busy') return;
  if (
    origin.option &&
    (!target ||
      target.bundle ||
      target.closedPr ||
      ctx.held ||
      !ctx.host.isShown(target.key, origin.place))
  )
    return;
  // 「PR を見る」は別の入力の文なので、声の入力には巻き込まない
  if (ctx.dictating.size && (origin.option || origin.place !== 'review')) {
    ctx.log.say(SEND_WAIT_NOTE);
    return;
  }
  if (ctx.held) {
    if (!isCancelWords(text)) {
      ctx.log.say(COUNTDOWN_REFUSAL);
      return;
    }
    if (!origin.keep) clearDraft(ctx, key);
    ctx.log.push(ctx.log.chat('user', text, true));
    await cancelHeld(ctx, 'cancel');
    return;
  }
  // 指摘と押した番号は、入力で書きかけの文とは別。
  if (!origin.keep && !origin.option) clearDraft(ctx, key);
  // 閉じた PR の相談の選択肢は、マージの返答の形のまま残っている。それを選ぶ文は、返答として渡さず、モデルにも送らない
  if (target?.closedPr && isChoiceText(text, target.closedPr.optionTexts)) {
    ctx.log.push(ctx.log.chat('user', text, true));
    ctx.log.say(CLOSED_PR_LINE);
    return;
  }
  if (!target || target.closedPr) {
    const turns = ctx.log.history();
    const owner = ctx.log.push(ctx.log.chat('user', text, false));
    return ask(ctx, key, origin, text, owner, turns);
  }
  return interpret(ctx, text, target, origin, undefined, false);
}

async function direct(ctx: Ctx, from: ChatEntry) {
  const offer = from.direction;
  const idle = ctx.phase.kind === 'idle' && !ctx.held && !ctx.dictating.size;
  if (!offer || !idle || !ctx.host.isShown(offer.target.key, offer.place))
    return;
  ctx.log.replace(from, { ...from, direction: undefined });
  // 渡せなかった文を入力に戻してあるので、渡すものは入力から外す
  if (ctx.drafts.get(offer.target.key) === offer.text)
    clearDraft(ctx, offer.target.key);
  await interpret(
    ctx,
    offer.text,
    offer.target,
    { place: offer.place },
    offer.owner,
    true,
  );
}

export function createReplyFlow(
  api: FlowApi,
  host: FlowHost,
  now: () => Date = () => new Date(),
): ReplyFlow {
  const log = createConversationLog(now);
  const ctx: Ctx = {
    api,
    host,
    log,
    drafts: new Map(),
    forcedBy: new Map(),
    unclear: new Map(),
    phase: { kind: 'idle' },
    held: undefined,
    dictating: new Set(),
  };
  const leave = () => void cancelHeld(ctx, 'leave');
  return {
    state: () => ({
      entries: log.entries(),
      phase: ctx.phase,
      preview: ctx.preview,
    }),
    canRefreshPane: () =>
      ctx.phase.kind === 'idle' && !ctx.held && !ctx.dictating.size,
    subscribe: log.subscribe,
    submit: (text, target, origin) => submit(ctx, text, target, origin),
    cancel: () => cancelHeld(ctx, 'cancel'),
    leave,
    recheck() {
      for (const source of ctx.dictating) source.check();
      const h = ctx.held;
      if (h && !host.isShown(h.target.key, h.origin.place)) leave();
    },
    direct: (from) => direct(ctx, from),
    setDictating(source, on) {
      if (on) ctx.dictating.add(source);
      else ctx.dictating.delete(source);
    },
    shown: (key, place) => host.isShown(key, place),
    draft: (key) => ctx.drafts.get(key) ?? '',
    setDraft(key, text) {
      if (text) ctx.drafts.set(key, text);
      else ctx.drafts.delete(key);
    },
    carryDraft(from, to) {
      const text = ctx.drafts.get(from);
      if (!text || ctx.drafts.get(to)) return;
      ctx.drafts.delete(from);
      ctx.drafts.set(to, text);
      log.emit('draft');
    },
    loadHistory: log.loadHistory,
    say: (text) => log.say(text),
    anchor: log.anchor,
    forced: (key) => ctx.forcedBy.get(key) ?? NOTHING_FORCED,
    updateProposal: log.updateProposal,
  };
}
