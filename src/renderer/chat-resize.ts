import { el } from './dom';

const KEY = 'twin.chatWidth';
export const CHAT_MIN = 280;
export const CHAT_MAX = 760;
const CHAT_DEFAULT = 356;
const STEP = 24;

export const clampChatWidth = (px: number): number =>
  Math.round(Math.min(CHAT_MAX, Math.max(CHAT_MIN, px)));

const stored = (): number => {
  try {
    const n = Number(localStorage.getItem(KEY));
    return Number.isFinite(n) && n > 0 ? clampChatWidth(n) : CHAT_DEFAULT;
  } catch {
    // 保存先が使えなくても、既定の幅で出せばよい（幅は見た目の好みで、無くても困らない）
    return CHAT_DEFAULT;
  }
};

const apply = (px: number, handle?: HTMLElement) => {
  const w = clampChatWidth(px);
  document.documentElement.style.setProperty('--chat-w', `${w}px`);
  handle?.setAttribute('aria-valuenow', String(w));
  return w;
};

const save = (px: number) => {
  try {
    localStorage.setItem(KEY, String(px));
  } catch {
    // 上と同じ。覚えられないだけで、いまの幅はそのまま使える
  }
};

/** ホームと「分身に聞く」の境目のつまみ。ドラッグか左右の矢印キーで幅を変え、次に開いたときも同じ幅にする */
export function chatResizeHandle(): HTMLElement {
  const handle = el('div', {
    class: 'chat-resize',
    role: 'separator',
    tabindex: '0',
    'aria-orientation': 'vertical',
    'aria-label': '「分身に聞く」の幅',
    'aria-valuemin': String(CHAT_MIN),
    'aria-valuemax': String(CHAT_MAX),
    title: 'ドラッグで幅を変える',
  });
  let width = apply(stored(), handle);

  // 動きと離す操作は window で聞く。ホームは定期的に描き直され、つまみが一度 DOM から外れると
  // pointer capture が切れて pointerup が届かず、離したあともカーソルを当てるだけで幅が変わってしまう
  handle.addEventListener('pointerdown', (down) => {
    if (down.button !== 0) return;
    down.preventDefault();
    handle.classList.add('dragging');
    const startX = down.clientX;
    const startW = width;
    const end = () => {
      handle.classList.remove('dragging');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', end);
      save(width);
    };
    const move = (e: PointerEvent) => {
      // ボタンが押されていない動きは、離したのを取りこぼしたということ。そこで終える
      if ((e.buttons & 1) === 0) return end();
      // 右の欄は右端に付いているので、左へ引くほど広くなる
      width = apply(startW + (startX - e.clientX), handle);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', end);
  });
  handle.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    width = apply(width + (e.key === 'ArrowLeft' ? STEP : -STEP), handle);
    save(width);
  });
  handle.addEventListener('dblclick', () => {
    width = apply(CHAT_DEFAULT, handle);
    save(width);
  });
  return handle;
}
