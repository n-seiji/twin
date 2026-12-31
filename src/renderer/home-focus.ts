import { focusByKey, trackKeyboardFocus } from './dom';

interface SavedFocus {
  key: string;
  open?: boolean;
}

/** 相談の再取得中は仮のカードになり、同じ確認と分かるまで操作を戻せない。 */
export function trackHomeFocus(col: HTMLElement) {
  const keyboardFocus = trackKeyboardFocus(col);
  let pending: { id: string; focus: SavedFocus; top: number } | undefined;
  // 待つ間に本人が別の場所を操作したら、後から位置を戻さない。
  const cancel = () => {
    pending = undefined;
  };
  for (const event of ['pointerdown', 'keydown', 'wheel'])
    document.addEventListener(event, cancel, true);

  return (
    shown: HTMLElement | null | undefined,
    id: string | undefined,
    consult: string | undefined,
    closed: boolean,
    top: number,
  ) => {
    const active = keyboardFocus();
    const focus = active?.dataset.focus
      ? { key: active.dataset.focus, open: active.closest('details')?.open }
      : undefined;
    if (shown && id) {
      for (const item of shown.querySelectorAll<HTMLElement>(
        'button, summary, input[type="checkbox"]',
      )) {
        item.dataset.focus = JSON.stringify([
          consult ?? id,
          closed,
          item.dataset.focus ?? item.className,
          item.textContent,
        ]);
      }
    }
    if (
      pending &&
      (pending.id !== id || document.activeElement !== document.body)
    )
      cancel();
    if (id && !consult && focus && active?.closest('.cv'))
      pending = { id, focus, top };
    const previous = consult ? pending : undefined;
    if (consult) cancel();
    return () => {
      const saved = previous?.focus ?? focus;
      if (!saved) return;
      const target = focusByKey(col, [saved.key]);
      if (!target) return;
      // summary を開閉した直後は toggle がまだ届いていないことがある。
      const details = target.closest('details');
      if (details && saved.open !== undefined) details.open = saved.open;
      return previous?.top;
    };
  };
}
