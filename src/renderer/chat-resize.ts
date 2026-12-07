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

  handle.addEventListener('pointerdown', (down) => {
    down.preventDefault();
    handle.setPointerCapture(down.pointerId);
    handle.classList.add('dragging');
    const startX = down.clientX;
    const startW = width;
    const move = (e: PointerEvent) => {
      // 右の欄は右端に付いているので、左へ引くほど広くなる
      width = apply(startW + (startX - e.clientX), handle);
    };
    const up = () => {
      handle.classList.remove('dragging');
      handle.removeEventListener('pointermove', move);
      save(width);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up, { once: true });
    handle.addEventListener('pointercancel', up, { once: true });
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
