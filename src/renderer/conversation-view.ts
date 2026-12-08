import { splitTicketRefs, type ChatMessage } from '../shared/chat';
import type { ChatProposal } from '../shared/route-change';
import type { Ticket } from '../shared/types';
import { el, errorText } from './dom';
import { proposalCard } from './proposal-card';
import type { ChatEntry, Entry, Phase, ReplyFlow } from './reply-flow';

/**
 * 会話の描画（ホームと、ダイヤの右の面で共有）。値は必ず textContent で入れる。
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

function messageBody(m: ChatMessage, deps: ConversationDeps): HTMLElement {
  const body = el('div', { class: 'msg-text' });
  if (m.role !== 'assistant') {
    body.textContent = m.text;
    return body;
  }
  for (const s of splitTicketRefs(m.text, deps.tickets()))
    body.append(
      'ref' in s
        ? el(
            'button',
            {
              type: 'button',
              class: 'chat-ref',
              onclick: () => deps.open(s.id),
            },
            s.ref,
          )
        : document.createTextNode(s.text),
    );
  return body;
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
    deps.flow.shown(offer.target.key);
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
      messageBody(m, deps),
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

export function entryViews(
  entries: readonly Entry[],
  deps: ConversationDeps,
): HTMLElement[] {
  return entries.map((e) =>
    e.kind === 'chat' ? messageView(e, deps) : doneView(e),
  );
}

const BUSY_TEXT = {
  interpreting: '読み取っています…',
  asking: '考え中…',
  sending: '分身に渡しています…',
} as const;

const countdownText = (secondsLeft: number): string =>
  `${secondsLeft} 秒後に分身に渡します`;

/**
 * いま分身がしていること（読み取り中、考え中、渡す前の 5 秒）。1 秒ごとに数が変わるが、描き直さず、この行の文字だけを直す
 * （相談の全文を描き直すと、読んでいる位置や選んだ文字が消える）。画面から外れた行は、聞くのをやめる
 */
export function statusRow(flow: ReplyFlow, key: string): HTMLElement | null {
  const first = flow.state().phase;
  // 数えている返答の取り消しは、その相談の下にだけ出す（別の相談の下に、取り消せないものを出さない）
  if (first.kind === 'idle' || first.key !== key) return null;
  const text = el('span', {}, '');
  const cancel = el(
    'button',
    {
      type: 'button',
      class: 'link',
      onclick: () => void flow.cancel(),
    },
    '取り消す',
  );
  const row = el(
    'div',
    { class: 'msg assistant msg-status', role: 'status' },
    el('span', { class: 'msg-who' }, WHO.assistant),
    el('div', { class: 'msg-main' }, text, ' ', cancel),
  );
  const show = (phase: Phase) => {
    cancel.hidden = phase.kind !== 'countdown';
    text.textContent =
      phase.kind === 'countdown'
        ? countdownText(phase.secondsLeft)
        : phase.kind === 'busy'
          ? BUSY_TEXT[phase.what]
          : '';
  };
  show(first);
  const stop = flow.subscribe(() => {
    if (!row.isConnected) return stop();
    show(flow.state().phase);
  });
  return row;
}
