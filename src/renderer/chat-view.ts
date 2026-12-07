import {
  CHAT_HISTORY_MAX_TURNS,
  splitTicketRefs,
  type ChatMessage,
} from '../shared/chat';
import type { ChatProposal } from '../shared/route-change';
import type { Ticket } from '../shared/types';
import { clear, el, errorText } from './dom';
import { proposalCard } from './proposal-card';

/**
 * ホームの右の列「分身に聞く」。質問を送って、答えを文字で見るだけ（読むだけ。ここから何かを動かさない）。
 * 答えはモデルの出力なので、必ず textContent で入れる。答えの中の `#12` は、知っているチケットに 1 つだけ当たるときだけ
 * そのチケットを開くボタンにする（それ以外の意味は持たせない）。
 * ホームは一覧の読み直しのたびに描き直されるので、この列は 1 度だけ作って、描き直しのたびに付け直す
 */

const EXAMPLES = (tickets: Ticket[]): string[] => {
  const n = tickets.find(
    (t) => t.stage !== 'done' && t.state === 'open',
  )?.number;
  return [
    n === undefined ? '止まっているものはある？' : `#${n} はなぜ止まった？`,
    'いま何をしてる？',
    '今日は何をした？',
  ];
};

/** 「12:44」。読めない時刻は空にする */
function timeLabel(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function mountChat(args: {
  tickets: () => Ticket[];
  open: (id: string) => void;
}): { root: HTMLElement; refresh: () => void } {
  let messages: ChatMessage[] = [];
  let waiting = false;
  let error = '';
  /** ボタンを押して、書き込みの返事を待っているカードの id */
  let applying: string | undefined;

  const log = el('div', {
    class: 'chat-log',
    role: 'log',
    'aria-live': 'polite',
  });
  const errorBox = el('p', { class: 'chat-error', role: 'alert' });
  const input = el('textarea', {
    class: 'chat-input',
    rows: '1',
    placeholder: '例: #12 はなぜ止まった？',
    'aria-label': '分身への質問',
  });
  const send = el('button', { type: 'submit', class: 'chat-send' }, '送る');
  const form = el(
    'form',
    { class: 'chat-form' },
    el('div', { class: 'chat-ask' }, input, send),
    el(
      'span',
      { class: 'muted chat-hint' },
      'Enter で送る・Shift+Enter で改行',
    ),
  );
  const root = el(
    'aside',
    { class: 'chat', 'aria-label': '分身に聞く' },
    el('h3', { class: 'home-head' }, '分身に聞く'),
    el(
      'p',
      { class: 'muted chat-note' },
      '答えるだけです。決める・動かすときは、チケットのボタンを使ってください。手順（ステップ）の変更は、頼むとカードが出て、ボタンを押したときだけ変わります。',
    ),
    log,
    errorBox,
    form,
  );

  const bubble = (m: ChatMessage): HTMLElement => {
    const body = el('div', { class: 'chat-text' });
    if (m.role === 'assistant') {
      for (const s of splitTicketRefs(m.text, args.tickets()))
        body.append(
          'ref' in s
            ? el(
                'button',
                {
                  type: 'button',
                  class: 'chat-ref',
                  onclick: () => args.open(s.id),
                },
                s.ref,
              )
            : document.createTextNode(s.text),
        );
    } else {
      body.textContent = m.text;
    }
    return el(
      'div',
      { class: `chat-msg ${m.role}` },
      el(
        'span',
        { class: 'chat-who' },
        m.role === 'user' ? 'あなた' : `分身 ${timeLabel(m.at)}`,
      ),
      body,
      m.proposal &&
        proposalCard(m.proposal, {
          busy: applying === m.proposal.id,
          apply: () => void decide(m.proposal as ChatProposal, 'apply'),
          cancel: () => void decide(m.proposal as ChatProposal, 'cancel'),
        }),
    );
  };

  /** カードのボタン。押せるのは待っているカードだけで、書くのは core（カードの id だけを送る） */
  const decide = async (p: ChatProposal, what: 'apply' | 'cancel') => {
    if (applying) return;
    applying = p.id;
    error = '';
    draw();
    let next: ChatProposal | undefined;
    try {
      next = await (what === 'apply'
        ? window.twin.applyRouteProposal(p.id)
        : window.twin.cancelRouteProposal(p.id));
    } catch (e) {
      // core は失敗のカードを保存してから投げる。読み直して、理由をカードに出す
      error = errorText(e);
      try {
        const saved = await window.twin.chatHistory();
        next = saved.find((m) => m.proposal?.id === p.id)?.proposal;
      } catch {
        // 読み直せなくても、エラーは出ている
      }
    } finally {
      applying = undefined;
    }
    if (next)
      messages = messages.map((m) =>
        m.proposal?.id === p.id ? { ...m, proposal: next } : m,
      );
    draw();
  };

  function draw(pin = false) {
    const stick =
      pin ||
      log.scrollHeight - log.scrollTop - log.clientHeight < 40 ||
      !log.scrollTop;
    const children: HTMLElement[] = messages.map(bubble);
    if (!messages.length && !waiting)
      children.push(
        el(
          'div',
          { class: 'chat-examples' },
          ...EXAMPLES(args.tickets()).map((q) =>
            el(
              'button',
              {
                type: 'button',
                class: 'chat-example secondary',
                onclick: () => {
                  input.value = q;
                  input.focus();
                },
              },
              q,
            ),
          ),
        ),
      );
    if (waiting)
      children.push(
        el(
          'div',
          { class: 'chat-msg assistant waiting' },
          el('span', { class: 'chat-who' }, '分身'),
          el('div', { class: 'chat-text' }, '考え中…'),
        ),
      );
    clear(log, ...children);
    errorBox.textContent = error;
    errorBox.hidden = !error;
    send.disabled = waiting;
    send.textContent = waiting ? '答えを待っています…' : '送る';
    if (stick) log.scrollTop = log.scrollHeight;
  }

  const submit = async () => {
    const question = input.value.trim();
    if (!question || waiting) return;
    const history = messages
      .slice(-CHAT_HISTORY_MAX_TURNS)
      .map(({ role, text }) => ({ role, text }));
    const asked: ChatMessage = {
      role: 'user',
      text: question,
      at: new Date().toISOString(),
    };
    messages = [...messages, asked];
    input.value = '';
    waiting = true;
    error = '';
    draw();
    try {
      const reply = await window.twin.askTwin(question, history);
      messages = [...messages, reply];
    } catch (e) {
      // 答えが来なかった質問は、会話に残らない。入力に戻して、そのまま送り直せるようにする
      messages = messages.filter((m) => m !== asked);
      input.value = question;
      error = errorText(e);
    } finally {
      waiting = false;
      draw(true);
    }
  };

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void submit();
  });
  input.addEventListener('keydown', (e) => {
    // 日本語の変換を確定する Enter では送らない
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229)
      return;
    e.preventDefault();
    void submit();
  });

  draw();
  window.twin.chatHistory().then(
    (saved) => {
      // 読んでいるあいだに送った分は、保存済みの末尾の後ろに残す
      messages = [...saved, ...messages];
      draw();
    },
    (e: unknown) => {
      error = `これまでの会話を読めませんでした: ${errorText(e)}`;
      draw();
    },
  );

  return { root, refresh: draw };
}
