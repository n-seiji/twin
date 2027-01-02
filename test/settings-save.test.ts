import { afterEach, expect, it, vi } from 'vitest';
import { mountKindEditor } from '../src/renderer/kind-editor';
import { restoreFocus } from '../src/renderer/dom';
import { mountMcp } from '../src/renderer/mcp';
import { DEFAULT_DEFINITIONS } from '../src/shared/definitions';

afterEach(() => vi.unstubAllGlobals());

class ElementStub extends EventTarget {
  children: ElementStub[] = [];
  classList = { toggle: vi.fn() };
  dataset: { key?: string } = {};
  focus = vi.fn();
  setSelectionRange = vi.fn();
  contains(child: ElementStub): boolean {
    return child === this || this.children.some((c) => c.contains(child));
  }
  querySelector(selector: string) {
    return this.all('input').find(
      (c) => selector === '[data-key="' + c.dataset.key + '"]',
    );
  }
  disabled = false;
  textContent = '';
  value = '';
  constructor(readonly tag: string) {
    super();
  }
  setAttribute(key: string, value: string) {
    if (key === 'data-key') this.dataset.key = value;
    else if (key === 'disabled') this.disabled = true;
    else Object.assign(this, { [key]: value });
  }
  append(child: ElementStub) {
    this.children.push(child);
  }
  replaceChildren() {
    this.children = [];
  }
  all(tag: string): ElementStub[] {
    return [
      ...(this.tag === tag ? [this] : []),
      ...this.children.flatMap((c) => c.all(tag)),
    ];
  }
  button(label: string) {
    return this.all('button').find(
      (b) => b.children[0]?.textContent === label,
    )!;
  }
}
const mount = (view: (root: HTMLElement) => void, twin: object) => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { twin }));
  vi.stubGlobal('document', {
    createElement: (tag: string) => new ElementStub(tag),
    createTextNode: (textContent: string) =>
      Object.assign(new ElementStub('text'), { textContent }),
  });
  const root = new ElementStub('section');
  view(root as unknown as HTMLElement);
  return root;
};

it.each([true, false])(
  '種類の編集は保存中だけ無効になる（成功 %s）',
  async (ok) => {
    const pending = Promise.withResolvers<unknown>();
    const saveDefinitions = vi.fn(() => pending.promise);
    const root = mount(mountKindEditor, { saveDefinitions });
    // 変更が無ければ保存しない
    root.button('保存').dispatchEvent(new Event('click'));
    expect(saveDefinitions).not.toHaveBeenCalled();
    const name = root.all('input')[0];
    name.value = '新しい名前';
    name.dispatchEvent(new Event('input'));
    root.button('保存').dispatchEvent(new Event('click'));
    root.button('保存').dispatchEvent(new Event('click'));
    expect(saveDefinitions).toHaveBeenCalledTimes(1);
    const locked = () =>
      root.all('fieldset').some((f) => f.disabled && f.all('input').length > 0);
    expect(locked()).toBe(true);
    expect(root.button('種類を足す').disabled).toBe(true);
    if (ok) pending.resolve({ definitions: DEFAULT_DEFINITIONS });
    else pending.reject(new Error('保存失敗'));
    await pending.promise.catch(() => {});
    expect(locked()).toBe(false);
    expect(root.button('種類を足す').disabled).toBe(false);
    if (!ok) expect(root.all('input')[0].value).toBe('新しい名前');
  },
);

it.each(['名前', '接続先', 'ヘッダー', '方式', '変更なし', '失敗'])(
  'MCP 追加中の変更を保つ（%s）',
  async (change) => {
    const pending = Promise.withResolvers<unknown[]>();
    const addMcp = vi.fn(() => pending.promise);
    const root = mount(mountMcp, {
      addMcp,
      onLoginEvent: vi.fn(),
      onCoreStopped: vi.fn(),
    });
    const fields = [...root.all('input'), ...root.all('select')];
    const values = ['first', 'https://example.invalid', 'X: secret', 'http'];
    fields.forEach((f, i) => (f.value = values[i]));
    const button = root.button('追加');
    button.dispatchEvent(new Event('click'));
    expect(button.disabled).toBe(true);
    button.dispatchEvent(new Event('click'));
    expect(addMcp).toHaveBeenCalledTimes(1);
    const index = ['名前', '接続先', 'ヘッダー', '方式'].indexOf(change);
    if (index >= 0)
      fields[index].value = values[index] = index === 3 ? 'sse' : 'next';
    if (change === '失敗') pending.reject(new Error('失敗'));
    else pending.resolve([]);
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(fields.map((f) => f.value)).toEqual(
      change === '変更なし' ? ['', '', '', 'http'] : values,
    );
    const status = root
      .all('span')
      .map((s) => s.textContent)
      .join('');
    expect(status).toContain(change === '失敗' ? '失敗' : 'first');
    expect(status).not.toContain('secret');
  },
);

it('作り直した欄にフォーカスを戻すとき、カーソルの位置も戻す', () => {
  vi.stubGlobal('CSS', { escape: String });
  const target = { focus: vi.fn(), setSelectionRange: vi.fn() };
  const old = {
    isConnected: false,
    dataset: { key: 'bug:name' },
    selectionStart: 2,
    selectionEnd: 3,
  };
  restoreFocus(
    { querySelector: () => target } as unknown as HTMLElement,
    old as unknown as HTMLElement,
  );
  expect(target.focus).toHaveBeenCalled();
  expect(target.setSelectionRange).toHaveBeenCalledWith(2, 3);
});

it('種類の id 変更後に読み直しても入力位置を保つ', async () => {
  vi.stubGlobal('CSS', { escape: String });
  const root = mount(mountKindEditor, {
    definitions: async () => ({ definitions: DEFAULT_DEFINITIONS }),
  });
  root.button('種類を足す').dispatchEvent(new Event('click'));
  const id = root.all('input').find((field) => field['aria-label'] === 'id')!;
  Object.assign(document, { activeElement: id });
  Object.assign(id, { value: 'newkind', selectionStart: 3, selectionEnd: 3 });
  id.dispatchEvent(new Event('input'));
  window.dispatchEvent(
    new CustomEvent('twin:settings', { detail: { on: true } }),
  );
  await vi.waitFor(() => {
    const next = root.all('input').find((field) => field.value === 'newkind')!;
    expect(next).not.toBe(id);
    expect(next.focus).toHaveBeenCalled();
    expect(next.setSelectionRange).toHaveBeenCalledWith(3, 3);
  });
});
