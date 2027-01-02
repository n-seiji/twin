import { focusByKey, trackKeyboardFocus } from './dom';

interface SavedFocus {
  key: string;
  open?: boolean;
}

/** 相談の再取得中は仮のカードになり、同じ確認と分かるまで操作を戻せない。 */
export function trackHomeFocus(col: HTMLElement) {
  const keyboardFocus = trackKeyboardFocus(col);
  let lastId: string | undefined;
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
    reading: (id: string) => boolean = () => false,
  ) => {
    const current = document.activeElement;
    const active =
      current && col.contains(current) && current.matches('.cv-pick')
        ? (current as HTMLElement)
        : keyboardFocus();
    const focus = active?.dataset.focus
      ? { key: active.dataset.focus, open: active.closest('details')?.open }
      : undefined;
    if (shown && id && !col.contains(shown)) {
      const keys = consult?.split(' ').sort();
      const group = keys?.join(' ') ?? id;
      for (const item of shown.querySelectorAll<HTMLElement>(
        'button, summary, input[type="checkbox"]',
      )) {
        // チェック欄はその課題の確認だけ、まとめて答えるボタンは全件が同じ場合だけ戻す。
        const ticket = item.dataset.focus?.match(
          /^(?:answer|tidy)-check:(.+)$/,
        )?.[1];
        const own = ticket && keys?.find((k) => k.startsWith(ticket + '@'));
        item.dataset.focus = JSON.stringify([
          own || group,
          closed,
          item.dataset.focus ?? item.className,
          item.textContent,
        ]);
      }
    }
    // 1 件を読み直す間だけまとまりが分かれ、別のカードが先頭に来ることがある。
    const waiting = (key: string) =>
      (key === id && !consult) ||
      (key.includes(' ') && key.split(' ').some(reading));
    if (pending && document.activeElement !== document.body) cancel();
    if (lastId && focus && active?.closest('.cv') && waiting(lastId))
      pending = { id: lastId, focus, top };
    lastId = id;
    const previous = consult && pending?.id === id ? pending : undefined;
    if (pending && !waiting(pending.id)) cancel();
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
