import { el } from './dom';
import type { ReplyFlow, ReplyTarget } from './reply-flow';

/**
 * 文を打って送る欄（ホームの下、ダイヤの右の面の下）。入力の文は、描き直しても消えないよう、欄を 1 度だけ作って使い回す。
 * 相談が出ていれば、文はその相談への返事として振り分ける（reply-flow）。出ていなければ「分身に聞く」
 */

/** 相談が出ているときの、送り先 */
export type ReplyScope =
  | { kind: 'none' }
  /** 相談の中身をまだ読めていない（確認のコメントの id が分からないので、振り分けられない） */
  | { kind: 'loading' }
  | { kind: 'ready'; target: ReplyTarget };

export interface ReplyBox {
  root: HTMLElement;
  /** いまの相談の状態と、「あとで」を出すか、例の文を、描き直しのたびに渡す */
  update(next: {
    scope: ReplyScope;
    later?: () => void;
    examples?: string[];
  }): void;
  focus(): void;
}

export const LOADING_LINE =
  '相談の中身を読み込んでいます。読み込めたら、もう一度送ってください';

export function replyBox(flow: ReplyFlow, label: string): ReplyBox {
  let scope: ReplyScope = { kind: 'none' };
  const input = el('textarea', {
    class: 'chat-input',
    rows: '1',
    'aria-label': label,
  });
  const send = el('button', { type: 'submit', class: 'chat-send' }, '送る');
  const later = el('button', { type: 'button', class: 'link' }, 'あとで');
  const chips = el('div', { class: 'chat-examples', hidden: true });
  const form = el(
    'form',
    { class: 'chat-form' },
    chips,
    el('div', { class: 'chat-ask' }, input, send),
    later,
  );
  const root = el('div', { class: 'reply-box' }, form);
  let postpone: (() => void) | undefined;
  let shown = '';
  // 同じ例のときは作り直さない（押している最中のボタンを、描き直しで消さない）
  const setExamples = (examples: string[]) => {
    const key = examples.join('\n');
    if (key === shown) return;
    shown = key;
    chips.hidden = !examples.length;
    chips.replaceChildren(
      ...examples.map((q) =>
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
    );
  };

  const submit = async () => {
    const text = input.value.trim();
    if (!text) return;
    if (scope.kind === 'loading') {
      flow.say(LOADING_LINE);
      return;
    }
    input.value = '';
    const { restore } = await flow.submit(
      text,
      scope.kind === 'ready' ? scope.target : undefined,
    );
    // 答えが来なかった文は、そのまま送り直せるよう、入力に戻す（打ち足していたら、その前に）
    if (restore) input.value = input.value ? `${text}\n${input.value}` : text;
  };
  const syncBusy = () => {
    send.disabled = flow.state().phase.kind === 'busy';
  };
  const stop = flow.subscribe((change) => {
    if (change === 'phase') syncBusy();
    // 画面から外れた欄は、聞くのをやめる
    if (!root.isConnected && connectedOnce) stop();
    else connectedOnce ||= root.isConnected;
  });
  let connectedOnce = false;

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
  later.addEventListener('click', () => postpone?.());
  syncBusy();

  return {
    root,
    update(next) {
      scope = next.scope;
      postpone = next.later;
      later.hidden = !next.later || scope.kind === 'none';
      input.placeholder =
        scope.kind === 'none'
          ? '分身に聞く・頼む'
          : '返事を書く、分身に聞く・頼む';
      setExamples(next.examples ?? []);
    },
    focus: () => input.focus(),
  };
}
