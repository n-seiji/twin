// 小さな DOM の組み立て。動的な値は必ず textContent で入れる（innerHTML に入れない）。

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
  node.replaceChildren();
  for (const child of children) {
    if (child === false || child === null || child === undefined) continue;
    node.append(
      typeof child === 'string' ? document.createTextNode(child) : child,
    );
  }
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
}
