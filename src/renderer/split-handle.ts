import { el } from './dom';

/** 右の欄の幅を変える境目のつまみ。ドラッグか左右の矢印キーで幅を変え、ダブルクリックで既定の幅に戻し、次に開いたときも同じ幅にする */
export interface SplitOptions {
  /** 幅を覚える localStorage のキー */
  key: string;
  /** 幅を渡す CSS の変数 */
  cssVar: string;
  className: string;
  label: string;
  /** 幅を許す範囲に収める（整数にする） */
  clamp: (px: number) => number;
  /** 覚えた幅が無いとき、ダブルクリックで戻るときの幅 */
  fallback: () => number;
  step?: number;
}

export function splitHandle(o: SplitOptions): HTMLElement {
  const { key, cssVar, clamp } = o;
  const step = o.step ?? 24;
  const handle = el('div', {
    class: o.className,
    role: 'separator',
    tabindex: '0',
    'aria-orientation': 'vertical',
    'aria-label': o.label,
    'aria-valuemin': String(clamp(0)),
    'aria-valuemax': String(clamp(Infinity)),
    title: 'ドラッグで幅を変える。ダブルクリックで元の幅',
  });

  const apply = (px: number): number => {
    const w = clamp(px);
    document.documentElement.style.setProperty(cssVar, `${w}px`);
    handle.setAttribute('aria-valuenow', String(w));
    return w;
  };
  const stored = (): number => {
    try {
      const n = Number(localStorage.getItem(key));
      return Number.isFinite(n) && n > 0 ? n : o.fallback();
    } catch {
      // 保存先が使えなくても、既定の幅で出せばよい（幅は見た目の好みで、無くても困らない）
      return o.fallback();
    }
  };
  const save = (px: number) => {
    try {
      localStorage.setItem(key, String(px));
    } catch {
      // 上と同じ。覚えられないだけで、いまの幅はそのまま使える
    }
  };
  let width = apply(stored());

  // 動きと離す操作は window で聞く。画面は定期的に描き直され、つまみが一度 DOM から外れると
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
      width = apply(startW + (startX - e.clientX));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', end);
  });
  handle.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    width = apply(width + (e.key === 'ArrowLeft' ? step : -step));
    save(width);
  });
  handle.addEventListener('dblclick', () => {
    width = apply(o.fallback());
    try {
      localStorage.removeItem(key);
    } catch {
      // 消せなくても、いまの幅は既定に戻っている
    }
  });
  return handle;
}
