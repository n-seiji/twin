// 小さな DOM の組み立て。動的な値は必ず textContent で入れる（innerHTML に入れない）。

export const keyboardClick = (event: Event) =>
  event instanceof MouseEvent && event.detail === 0;

export function preventEnterRepeat(event: Event) {
  const key = event as KeyboardEvent;
  if (key.key === 'Enter' && key.repeat) key.preventDefault();
}

type Child = Node | string | false | null | undefined;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Record<string, string | boolean | ((e: Event) => void)>> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (typeof value === 'function')
      node.addEventListener(key.replace(/^on/, '').toLowerCase(), value);
    else if (key === 'class') node.className = String(value);
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, value);
  }
  for (const child of children) {
    if (child === false || child === null || child === undefined) continue;
    node.append(
      typeof child === 'string' ? document.createTextNode(child) : child,
    );
  }
  return node;
}

export function clear(node: Element, ...children: Child[]): void {
  // 選択中の文字を消さないよう、渡された子のうち、すでにこの親にいる最初の 1 つだけを残す。
  const kept = children.find(
    (c): c is Node => !!c && typeof c !== 'string' && c.parentNode === node,
  );
  if (kept) {
    for (const sibling of Array.from(node.childNodes))
      if (sibling !== kept) node.removeChild(sibling);
  } else node.replaceChildren();
  let before = kept;
  for (const child of children) {
    if (child === false || child === null || child === undefined) continue;
    if (child === kept) {
      before = undefined;
      continue;
    }
    const next =
      typeof child === 'string' ? document.createTextNode(child) : child;
    if (before) node.insertBefore(next, before);
    else node.append(next);
  }
}

/** 並びを rows に合わせる。同じ行は外さない（外して付け直すと、折り返しの計算が全部やり直しになる） */
export function syncRows(parent: Element, rows: readonly Element[]): void {
  rows.forEach((row, i) => {
    const old = parent.children[i];
    if (old === row) return;
    if (old) old.replaceWith(row);
    else parent.append(row);
  });
  while (parent.children.length > rows.length)
    parent.lastElementChild!.remove();
}

export function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // IPC 越しのエラーは "Error invoking remote method 'x': Error: ..." になるので本文だけ残す
  return message.replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    '',
  );
}

/** 開いているか・閉じているかの記憶。描き直しても、本人が開閉したものを保つ（キーは「チケット:場所」） */
export type OpenState = Map<string, boolean>;

/** `<details>`。本人が開閉したら state に残し、作り直したときはそれに合わせる。まだ触っていなければ initial */
export function rememberedDetails(
  state: OpenState,
  key: string,
  initial: boolean,
  props: Partial<Record<string, string | boolean>>,
  ...children: Parameters<typeof el>[2][]
): HTMLDetailsElement {
  const node = el(
    'details',
    {
      ...props,
      open: state.get(key) ?? initial,
      // 作ったときに出る toggle は、記憶と同じなので何もしない
      ontoggle: () => {
        if (node.open !== (state.get(key) ?? initial))
          state.set(key, node.open);
      },
    },
    ...children,
  );
  return node;
}

export function trackKeyboardFocus(root: HTMLElement) {
  // 別の窓に移ると :focus-visible が外れる。同じボタンでマウスからキーへ移ると focusin は来ない。
  let keyboardFocus = false;
  const rememberFocus = (event: Event) => {
    keyboardFocus = (event.target as HTMLElement).matches(':focus-visible');
  };
  root.addEventListener('focusin', rememberFocus);
  root.addEventListener('keydown', rememberFocus);

  return () => {
    const active = document.activeElement as HTMLElement | null;
    if (
      active &&
      root.contains(active) &&
      (document.hasFocus() ? active.matches(':focus-visible') : keyboardFocus)
    )
      return active;
    return undefined;
  };
}

export function focusByKey(root: HTMLElement, keys: string[]) {
  for (const key of keys) {
    const target = root.querySelector<HTMLElement>(
      `[data-focus="${CSS.escape(key)}"]:not(:disabled)`,
    );
    if (target) {
      // 「片付ける」を開いた直後は、開閉を記憶する toggle がまだ届かないことがある。
      const details = target.closest('details');
      if (details && target.tagName !== 'SUMMARY') details.open = true;
      target.focus({ preventScroll: true });
      return target;
    }
  }
  return undefined;
}

/** 面を描き直したあと、触っていたものにフォーカスを戻す（使い回した欄はそのもの、作り直した見出しは同じキーのもの） */
export function restoreFocus(
  root: HTMLElement,
  active: HTMLElement | undefined,
) {
  if (!active) return;
  const key = active.dataset.key;
  const target = active.isConnected
    ? active
    : key
      ? root.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)
      : null;
  target?.focus({ preventScroll: true });
  // 作り直した文字の欄は、カーソルが先頭になる。続きを打っても文が崩れないように戻す
  const { selectionStart, selectionEnd } = active as HTMLInputElement;
  // 文字の欄でなければ undefined か null（チェックの欄などで呼ぶと例外になる）
  if (target && target !== active && typeof selectionStart === 'number')
    (target as HTMLInputElement).setSelectionRange(
      selectionStart,
      selectionEnd,
    );
}
