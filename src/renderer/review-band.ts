import { escapeHiddenChars } from '../shared/printable';
import { statusSlot } from './conversation-view';
import { clear, el } from './dom';
import type { ReplyFlow } from './reply-flow';
import type { LineRef } from './review-diff';
import { onOldVersion, placeOf, type ReviewComment } from './review-send';

/** 「PR を見る」画面の一番下（固定）の、指摘の入力。入力欄は 1 度だけ作り、状態が変わっても作り直さない（打ちかけの文と、フォーカスを残す） */

export const NO_CONSULT_NOTE =
  '分身がマージの確認を出したら、この指摘を渡せます';
export const NO_OPTION_NOTE =
  'いまの相談には、直してほしい点を渡す選択肢がありません。分身がマージの確認を出したら、この指摘を渡せます';
export const STALE_COMMENT_NOTE = '前の版に付けた指摘';

export interface BandState {
  comments: readonly ReviewComment[];
  /** いまの変更の先頭のコミット。指摘のコミットと違えば、前の版に付けたもの */
  head: string;
  /** 渡せない理由（渡せるときは undefined） */
  cannotSend: string | undefined;
  /** 渡している途中（読み取り中、5 秒の取り消し待ち、送信中） */
  busy: boolean;
  /** この画面の指摘を渡している途中。渡す文と一覧が食い違わないように、足す・消すを止める */
  locked: boolean;
  warning: string | undefined;
  note: string | undefined;
  /** 指摘を渡す相談の鍵（受け取った内容と数える行を、この相談の動きにだけ出す。相談が無ければ空） */
  key: string;
}

export interface BandHandlers {
  /** 入力欄の文（「見た」「次」も含む）。返すと入力欄を空にする */
  submit(text: string, andSend: boolean): boolean;
  edit(): void;
  remove(id: string): void;
  clearSelection(): void;
}

export interface Band {
  root: HTMLElement;
  sync(state: BandState): void;
  /** これまでの会話（分身の一言）。長くなるので、ここだけがスクロールする */
  thread(nodes: Node[]): void;
  draft(): string;
  target(ref: LineRef | undefined): void;
  focus(): void;
  dispose(): void;
}

const NONE: BandState = {
  comments: [],
  head: '',
  cannotSend: undefined,
  busy: false,
  locked: false,
  warning: undefined,
  note: undefined,
  key: '',
};

export function createBand(on: BandHandlers, flow: ReplyFlow): Band {
  let state = NONE;
  const thread = el('div', { class: 'rv-thread', role: 'status' });
  const list = el('ul', { class: 'rv-pending' });
  const target = el('div', { class: 'rv-target' });
  const note = el('p', { class: 'rv-note', role: 'status' });
  const warning = el('span', { class: 'rv-error', role: 'alert' });
  const input = el('textarea', {
    class: 'chat-input',
    rows: '1',
    'aria-label': '直してほしいところを分身に書く',
    placeholder: '直してほしいところを分身に書く',
  });
  const add = el(
    'button',
    { type: 'button', class: 'secondary' },
    '指摘に加える',
  );
  const send = el('button', { type: 'submit', class: 'chat-send' }, '');
  const form = el(
    'form',
    { class: 'rv-form' },
    el(
      'div',
      { class: 'chat-ask' },
      input,
      el('div', { class: 'rv-actions' }, add, send),
    ),
  );
  // 受け取った内容、数える行、「取り消す」は、入力の真上の 1 か所に出す（スクロールする thread や指摘の一覧の中に入れない）
  const slot = statusSlot(flow, 'review', input);
  const root = el(
    'div',
    { class: 'rv-band' },
    thread,
    list,
    note,
    warning,
    target,
    slot.root,
    form,
  );

  const submit = (andSend: boolean) => {
    if (on.submit(input.value, andSend)) input.value = '';
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.cannotSend === undefined) {
      if (input.value.trim() || state.comments.length) submit(true);
    } else submit(false);
  });
  add.addEventListener('click', () => submit(false));
  input.addEventListener('input', on.edit);
  input.addEventListener('keydown', (e) => {
    // 日本語の変換を確定する Enter では送らない
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229)
      return;
    e.preventDefault();
    if (!e.repeat) form.requestSubmit();
  });

  const item = (c: ReviewComment) =>
    el(
      'li',
      {},
      placeOf(c)
        ? el('code', {}, escapeHiddenChars(placeOf(c)!))
        : el('span', { class: 'rv-whole' }, 'PR 全体'),
      el('span', { class: 'rv-ctext' }, c.text),
      onOldVersion(c, state.head)
        ? el('span', { class: 'rv-stale' }, STALE_COMMENT_NOTE)
        : null,
      el(
        'button',
        {
          type: 'button',
          class: 'link',
          disabled: state.locked,
          onclick: () => {
            if (!state.locked) on.remove(c.id);
          },
        },
        '消す',
      ),
    );

  let shown: string | undefined | null = null;
  return {
    root,
    target(ref) {
      const place = ref && placeOf(ref);
      if (shown === place) return;
      shown = place;
      clear(
        target,
        place
          ? el('code', {}, escapeHiddenChars(place))
          : el(
              'span',
              { class: 'rv-hint' },
              'PR 全体への指摘。行を押すと、その行に付きます',
            ),
        place ? el('span', {}, 'への指摘') : null,
        place
          ? el(
              'button',
              {
                type: 'button',
                class: 'secondary small',
                onclick: on.clearSelection,
              },
              'PR 全体への指摘にする',
            )
          : null,
      );
    },
    sync(next) {
      const redraw =
        state.comments !== next.comments ||
        state.head !== next.head ||
        state.locked !== next.locked;
      state = next;
      slot.follow(next.key);
      if (redraw) clear(list, ...next.comments.map(item));
      if (warning.textContent !== (next.warning ?? ''))
        warning.textContent = next.warning ?? '';
      list.hidden = !next.comments.length;
      const reason =
        next.cannotSend !== undefined && next.comments.length
          ? next.cannotSend
          : undefined;
      note.textContent = next.note ?? reason ?? '';
      note.hidden = !note.textContent;
      const sendable = next.cannotSend === undefined;
      add.hidden = !sendable;
      send.textContent = sendable
        ? `分身に渡す${next.comments.length ? `（${next.comments.length} 件）` : ''}`
        : '指摘に加える';
      send.disabled = sendable ? next.busy : next.locked;
      add.disabled = next.locked;
    },
    thread: (nodes) => {
      clear(thread, ...nodes);
      thread.hidden = !nodes.length;
    },
    draft: () => input.value,
    focus: () => input.focus({ preventScroll: true }),
    dispose: slot.dispose,
  };
}
