import { splitTicketRefs } from '../shared/chat';
import type { ChatProposal } from '../shared/route-change';
import type { Ticket } from '../shared/types';
import { commentBody } from './body-view';
import { followChat, type ChatPosition } from './home';
import { clampText } from './clamp-text';
import { el, errorText } from './dom';
import { proposalCard } from './proposal-card';
import type { ChatEntry, Entry, Place, ReplyFlow } from './reply-flow';

/**
 * 会話の描画（ホームと、チケットの右の面で共有）。値は必ず textContent で入れる。
 * 分身の答えはモデルの出力なので、答えの中の `#12` は、知っているチケットに 1 つだけ当たるときだけ、そのチケットを開くボタンにする。
 * 手順の変更のカードのボタンは、これまでどおり core が検証した値だけで動く
 */

export interface ConversationDeps {
  flow: ReplyFlow;
  tickets: () => Ticket[];
  open: (id: string) => void;
  /** カードのボタンの状態が変わったので描き直す */
  redraw: () => void;
}

/** ボタンを押して、書き込みの返事を待っているカードの id */
let applyingProposal: string | undefined;

export const DIRECTION_BUTTON = 'この文をそのまま方針として渡す';

const WHO = { user: 'あなた', assistant: '分身' } as const;

/** カードのボタン。押せるのは待っているカードだけで、書くのは core（カードの id だけを送る） */
async function decide(
  deps: ConversationDeps,
  p: ChatProposal,
  what: 'apply' | 'cancel',
): Promise<void> {
  if (applyingProposal) return;
  applyingProposal = p.id;
  deps.redraw();
  let next: ChatProposal | undefined;
  try {
    next = await (what === 'apply'
      ? window.twin.applyRouteProposal(p.id)
      : window.twin.cancelRouteProposal(p.id));
  } catch (e) {
    // core は失敗のカードを保存してから投げる。読み直して、理由をカードに出す
    deps.flow.say(errorText(e));
    try {
      const saved = await window.twin.chatHistory();
      next = saved.find((m) => m.proposal?.id === p.id)?.proposal;
    } catch {
      // 読み直せなくても、エラーは出ている
    }
  } finally {
    applyingProposal = undefined;
  }
  if (next) deps.flow.updateProposal(p.id, next);
  else deps.redraw();
}

/** 全文を開いている、本人の長い文（描き直しても開いたまま） */
const openedUserText = new WeakSet<ChatEntry>();

/** 本人の文。長いものは先頭の数行と「全文」にする（数える行や入力を、長い文が押し出さない） */
function userBody(e: ChatEntry): HTMLElement {
  const body = el('div', { class: 'msg-text' });
  const { shown, clipped } = clampText(e.message.text);
  if (!clipped) {
    body.textContent = e.message.text;
    return body;
  }
  const text = el('span', {});
  const toggle = el('button', { type: 'button', class: 'link' });
  const sync = () => {
    const open = openedUserText.has(e);
    text.textContent = open ? e.message.text : shown;
    toggle.textContent = open ? '畳む' : '全文';
    toggle.setAttribute('aria-expanded', String(open));
  };
  toggle.addEventListener('click', () => {
    if (!openedUserText.delete(e)) openedUserText.add(e);
    sync();
  });
  sync();
  body.append(text, ' ', toggle);
  return body;
}

/** チケットへの参照（番号）。押すとそのチケットを開く */
// button にすると、前後の「（」「、」と切り離されて折り返す
export const refLink = (
  s: { ref: string; id: string },
  open: (id: string) => void,
): HTMLElement =>
  el(
    'a',
    {
      href: '#',
      class: 'chat-ref',
      onclick: (e: Event) => {
        e.preventDefault();
        open(s.id);
      },
    },
    s.ref,
  );

function messageBody(e: ChatEntry, deps: ConversationDeps): HTMLElement {
  const m = e.message;
  if (m.role !== 'assistant') return userBody(e);
  // プロンプトは記法を禁じているが、守られなかったときに記号のまま見せない（コメントの表示と同じ分け方）
  return el(
    'div',
    { class: 'msg-text md' },
    commentBody(m.text, (text) =>
      splitTicketRefs(text, deps.tickets()).map((s) =>
        'ref' in s ? refLink(s, deps.open) : document.createTextNode(s.text),
      ),
    ),
  );
}

/** 聞き返しが続いたときと、振り分けが使えないときの、1 つだけの道。押せるのは、その相談が出ていて、何も動いていないとき */
function directionButton(
  e: ChatEntry,
  deps: ConversationDeps,
): HTMLElement | null {
  const offer = e.direction;
  if (!offer) return null;
  const usable =
    deps.flow.state().phase.kind === 'idle' &&
    deps.flow.shown(offer.target.key, offer.place);
  return el(
    'button',
    {
      type: 'button',
      class: 'link',
      disabled: !usable,
      onclick: () => void deps.flow.direct(e),
    },
    DIRECTION_BUTTON,
  );
}

function messageView(e: ChatEntry, deps: ConversationDeps): HTMLElement {
  const m = e.message;
  const proposal = m.proposal;
  return el(
    'div',
    { class: `msg ${m.role}` },
    el('span', { class: 'msg-who' }, WHO[m.role]),
    el(
      'div',
      { class: 'msg-main' },
      messageBody(e, deps),
      directionButton(e, deps),
      proposal &&
        proposalCard(proposal, {
          busy: applyingProposal === proposal.id,
          apply: () => void decide(deps, proposal, 'apply'),
          cancel: () => void decide(deps, proposal, 'cancel'),
        }),
    ),
  );
}

/** 答えた相談は、題と、何と答えたかの 1 行 */
function doneView(e: Extract<Entry, { kind: 'done' }>): HTMLElement {
  return el(
    'div',
    { class: 'past' },
    el('i', { class: `mk ${e.mark}` }),
    el('span', { class: 'past-title', title: e.title }, e.title),
    el('span', { class: 'past-said' }, e.said),
  );
}

export type EntryCache = WeakMap<Entry, { node: HTMLElement; refs: string }>;

export function entryViews(
  entries: readonly Entry[],
  deps: ConversationDeps,
  cache?: EntryCache,
): HTMLElement[] {
  let mapping: string | undefined;
  return entries.map((e) => {
    if (!cache || (e.kind === 'chat' && (e.direction || e.message.proposal)))
      return e.kind === 'chat' ? messageView(e, deps) : doneView(e);
    const refs =
      e.kind === 'chat' &&
      e.message.role === 'assistant' &&
      e.message.text.includes('#')
        ? (mapping ??= JSON.stringify(
            deps.tickets().map((t) => [t.repo, t.number, t.id]),
          ))
        : '';
    const prior = cache.get(e);
    if (prior?.refs === refs) return prior.node;
    const node = e.kind === 'chat' ? messageView(e, deps) : doneView(e);
    // 「全文」の開閉は別の画面でも変わる。
    if (!node.querySelector('button')) cache.set(e, { node, refs });
    return node;
  });
}

export function chatPreview(flow: ReplyFlow, key?: string): HTMLElement | null {
  const { phase, preview } = flow.state();
  if (
    phase.kind !== 'busy' ||
    phase.what !== 'asking' ||
    (key !== undefined && phase.key !== key)
  )
    return null;
  return el(
    'div',
    {
      class: 'msg assistant chat-preview',
      'aria-hidden': 'true',
      hidden: !preview,
    },
    el('span', { class: 'msg-who' }, WHO.assistant),
    el('div', { class: 'msg-text' }, preview ?? ''),
  );
}

const positions = new WeakMap<HTMLElement, ChatPosition>();

// 入力欄の高さが変わっても、本人が上に戻らなければ末尾を追う。面を作り直すとスクロールの要素も変わる。
export function chatScroll(scroll: HTMLElement, initial?: ChatPosition) {
  const known = positions.get(scroll);
  if (known) return known;
  const position = initial ?? { following: true, top: scroll.scrollTop };
  positions.set(scroll, position);
  scroll.addEventListener('scroll', () => {
    const top = scroll.scrollTop;
    position.following = followChat(
      position,
      top,
      scroll.scrollHeight - scroll.clientHeight - top,
    );
    position.top = top;
  });
  return position;
}

export function followBottom(scroll: HTMLElement) {
  const position = chatScroll(scroll);
  scroll.scrollTop = scroll.scrollHeight;
  position.top = scroll.scrollTop;
  position.following = true;
}

export function updateChatPreview(root: HTMLElement, text: string): void {
  const row = root.querySelector<HTMLElement>('.chat-preview');
  const scroll = row?.closest<HTMLElement>('.conv-scroll, .pane-body');
  if (!row || !scroll) return;
  row.hidden = !text;
  row.querySelector('.msg-text')!.textContent = text;
  if (chatScroll(scroll).following) followBottom(scroll);
}

const BUSY_TEXT = {
  interpreting: '読み取っています…',
  asking: '考え中…',
  sending: '分身に渡しています…',
} as const;

const countdownText = (secondsLeft: number): string =>
  `${secondsLeft} 秒後に分身に渡します`;

export interface StatusSlot {
  root: HTMLElement;
  /** どの相談の動きを出すか（入力が向いている相談の鍵。相談が無いときは空）。向き先が変わったら、出していたものを消す */
  follow(key: string): void;
  /** flow を聞くのをやめる */
  dispose(): void;
}

/**
 * いま分身がしていること（読み取り中、考え中、受け取った内容と渡す前の 5 秒と「取り消す」、渡している最中）を出す、入力の真上の 1 か所。
 * 文を打った場所の入力ごとに 1 つ作り、スクロールする所には入れない（会話や指摘の一覧が長くなっても、数える行と「取り消す」が押し出されない）。
 * 1 秒ごとに数が変わるが、描き直さず、この中の文字だけを直す（入力の文字とフォーカスを保つ）
 */
export function statusSlot(
  flow: ReplyFlow,
  place: Place,
  input: HTMLElement,
): StatusSlot {
  const understood = el('p', { class: 'status-understood' });
  const text = el('span', {});
  const cancel = el(
    'button',
    {
      type: 'button',
      class: 'link',
      onclick: () => {
        void flow.cancel();
        // 押したボタンは消える。キーボードの続きを、文を直せる入力に移す
        input.focus();
      },
    },
    '取り消す',
  );
  const root = el(
    'div',
    { class: 'status-slot', role: 'status', hidden: true },
    understood,
    el('div', { class: 'status-line' }, text, ' ', cancel),
  );
  let key = '';
  const show = () => {
    const phase = flow.state().phase;
    const mine =
      phase.kind !== 'idle' && phase.place === place && phase.key === key;
    root.hidden = !mine;
    if (!mine) return;
    const counting = phase.kind === 'countdown';
    cancel.hidden = !counting;
    understood.hidden = !counting;
    understood.textContent = counting ? phase.understood : '';
    text.textContent = counting
      ? countdownText(phase.secondsLeft)
      : BUSY_TEXT[phase.what];
  };
  const stop: () => void = flow.subscribe((change) => {
    if (change !== 'preview') show();
  });
  show();
  return {
    root,
    follow(next) {
      key = next;
      show();
    },
    dispose: stop,
  };
}
