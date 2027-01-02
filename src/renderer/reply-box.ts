import { el } from './dom';
import { statusSlot } from './conversation-view';
import {
  createDictation,
  startMicrophone,
  sendBlock,
  type DictationPhase,
  type DictationState,
} from './dictation';
import type { Place, ReplyFlow, ReplyTarget } from './reply-flow';

/**
 * 文を打って送る欄（ホームの下、チケットの右の面の下）。入力の文は、描き直しても消えないよう、欄を 1 度だけ作って使い回す。
 * 打ちかけの文は、相談ごとに flow が持つ（別の画面へ移っても、相談が同じなら、戻ったときに残っている。ホームと面で同じ相談なら同じ文）。
 * 相談が出ていれば、文はその相談への返事として振り分ける（reply-flow）。出ていなければ「分身に聞く」
 */

/** 相談が出ているときの、送り先 */
export type ReplyScope =
  | { kind: 'none' }
  /** 相談の中身をまだ読めていない（確認のコメントの id が分からないので、振り分けられない） */
  | { kind: 'loading' }
  | { kind: 'ready'; target: ReplyTarget };

export interface ReplyBox {
  dispose(): void;
  root: HTMLElement;
  /** いまの相談の状態と、「あとで」を出すか、例の文を、描き直しのたびに渡す */
  update(next: {
    scope: ReplyScope;
    later?: () => void;
    examples?: string[];
  }): void;
  focus(): void;
  /** 欄が空のときだけ文を入れ（送らない）、カーソルを置く。打ちかけの文は消さない */
  prefill(text: string): void;
}

export const LOADING_LINE =
  '相談の中身を読み込んでいます。読み込めたら、もう一度送ってください';

/** 下書きの鍵。相談が決まっているときだけ、その相談の鍵。それ以外は 1 つの空の鍵 */
const draftKey = (scope: ReplyScope): string =>
  scope.kind === 'ready' ? scope.target.key : '';

export function replyBox(
  flow: ReplyFlow,
  label: string,
  place: Place,
): ReplyBox {
  let scope: ReplyScope = { kind: 'none' };
  let draftId = '';
  const input = el('textarea', {
    class: 'chat-input',
    rows: '1',
    'aria-label': label,
  });
  const send = el(
    'button',
    { type: 'submit', class: 'chat-send' },
    '送る',
    el('kbd', { 'aria-hidden': 'true' }, '↵'),
  );
  const later = el('button', { type: 'button', class: 'link' }, 'あとで');
  // 声の入力（R-33）。押して録り、もう一度押すか 20 秒で止めて、文字にして欄に入れる
  const mic = el(
    'button',
    { type: 'button', class: 'voice-toggle', 'aria-pressed': 'false' },
    '声で入力',
  );
  const micNote = el('p', {
    class: 'dictation-note',
    role: 'status',
    hidden: true,
  });
  const chips = el('div', { class: 'chat-examples', hidden: true });
  const form = el(
    'form',
    { class: 'chat-form' },
    chips,
    el('div', { class: 'chat-ask' }, input, mic, later, send),
    micNote,
  );
  // 受け取った内容と、数える行と「取り消す」は、この入力の真上に出す（スクロールする会話の中には入れない）
  const slot = statusSlot(flow, place, input);
  const root = el('div', { class: 'reply-box' }, slot.root, form);
  let postpone: (() => void) | undefined;
  let shown = '';
  // 同じ例のときは作り直さない（押している最中のボタンを、描き直しで消さない）
  const setExamples = (examples: string[]) => {
    const signature = examples.join('\n');
    if (signature === shown) return;
    shown = signature;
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
              flow.setDraft(draftId, q);
              input.focus();
            },
          },
          q,
        ),
      ),
    );
  };

  /** 入力の文字を、いまの相談の下書きに合わせる（flow が文を戻したときと、相談が変わったとき） */
  const syncInput = () => {
    const draft = flow.draft(draftId);
    if (input.value !== draft) input.value = draft;
  };

  let voicePhase: DictationPhase = 'idle';
  const submit = async () => {
    // 断るのは flow（submit と direct）。ここは、欄の下に理由を 1 行出すためだけに見る。打ってある文は消さない
    const blocked = sendBlock(voicePhase);
    if (blocked) {
      micNote.textContent = blocked;
      micNote.hidden = false;
      return;
    }
    const text = input.value.trim();
    if (!text) return;
    if (scope.kind === 'loading') {
      flow.say(LOADING_LINE);
      return;
    }
    // 受け付けたら、flow が下書きを空にする。渡せなかった文は、flow が下書きに戻す
    await flow.submit(text, scope.kind === 'ready' ? scope.target : undefined, {
      place,
    });
  };
  // flow が busy か、声の入力が動いているあいだ。片方が終わっても、もう片方が続いていれば無効のまま
  const syncBusy = () => {
    send.disabled = flow.state().phase.kind === 'busy' || voicePhase !== 'idle';
  };
  const stop = flow.subscribe((change) => {
    if (change === 'phase') syncBusy();
    if (change === 'draft') syncInput();
    dictation.check();
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void submit();
  });
  input.addEventListener('input', () => flow.setDraft(draftId, input.value));
  input.addEventListener('keydown', (e) => {
    // 日本語の変換を確定する Enter では送らない
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229)
      return;
    e.preventDefault();
    if (!e.repeat) void submit();
  });
  later.addEventListener('click', () => postpone?.());

  const MIC_LABEL = {
    idle: '声で入力',
    starting: '声で入力',
    recording: '止める',
    working: '声で入力',
  };
  const showDictation = ({ phase, note }: DictationState) => {
    voicePhase = phase;
    flow.setDictating(dictation, phase !== 'idle');
    syncBusy();
    mic.textContent = MIC_LABEL[phase];
    mic.setAttribute('aria-pressed', String(phase === 'recording'));
    mic.disabled = phase === 'starting' || phase === 'working';
    micNote.textContent = note;
    micNote.hidden = !note;
  };
  const dictation = createDictation({
    start: startMicrophone,
    target: () => ({
      connected: root.isConnected && !root.closest('[inert]'),
      key: draftId,
    }),
    visible: () => !root.closest('[hidden]'),
    transcribe: (samples) => window.twin.transcribe(samples),
    // カーソルの位置に入れる（選んでいる文字は置き換える）。欄を触っていなければ末尾
    insert(text) {
      // 欄が使い回されて別の相談に付け替えられていても、いまの相談の下書きから組む
      syncInput();
      input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end');
      flow.setDraft(draftId, input.value);
      // 文字にしている間に本人が別の欄へ移っていたら、そこから奪わない
      const active = document.activeElement;
      if (!active || active === document.body || root.contains(active))
        input.focus();
    },
    change: showDictation,
  });
  mic.addEventListener('click', () => void dictation.toggle());
  syncBusy();

  return {
    root,
    dispose() {
      stop();
      slot.dispose();
      dictation.dispose();
    },
    update(next) {
      // 相談を読み込んでいるあいだに入れた文（ホームからの例など）を、読み込めた相談に連れていく
      const loaded = scope.kind === 'loading' && next.scope.kind === 'ready';
      scope = next.scope;
      draftId = draftKey(scope);
      if (loaded) flow.carryDraft('', draftId);
      slot.follow(draftId);
      syncInput();
      dictation.check();
      postpone = next.later;
      later.hidden = !next.later || scope.kind === 'none';
      input.placeholder =
        scope.kind === 'none'
          ? '分身に聞く・頼む'
          : '返事を書く、分身に聞く・頼む';
      setExamples(next.examples ?? []);
    },
    focus: () => input.focus(),
    prefill(text) {
      if (!input.value) {
        input.value = text;
        flow.setDraft(draftId, text);
      }
      input.focus();
    },
  };
}
