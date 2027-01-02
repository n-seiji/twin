import { afterEach, expect, it, vi } from 'vitest';
import { mountMcp } from '../src/renderer/mcp';
import { CORE_STOPPED } from '../src/shared/types';

class Box extends EventTarget {
  children: Box[] = [];
  textContent = '';
  hidden = false;
  className = '';
  setAttribute(key: string) {
    if (key === 'hidden') this.hidden = true;
  }
  append(child: Box) {
    this.children.push(child);
  }
  replaceChildren() {
    this.children = [];
  }
  find(matches: (box: Box) => boolean): Box | undefined {
    if (matches(this)) return this;
    for (const child of this.children) {
      const found = child.find(matches);
      if (found) return found;
    }
  }
  click(label: string) {
    this.find((box) =>
      box.children.some((child) => child.textContent === label),
    )!.dispatchEvent(new Event('click'));
  }
}

afterEach(() => vi.unstubAllGlobals());

it('MCP のログイン開始後に core が止まったら待機を解除して案内を出す', async () => {
  let stopped!: (message: string) => void;
  const loginMcp = vi.fn(async () => {});
  vi.stubGlobal('window', {
    twin: {
      listMcp: async () => [
        {
          name: 'demo',
          transport: 'http',
          status: 'needs_auth',
          target: 'demo',
        },
      ],
      loginMcp,
      onLoginEvent: vi.fn(),
      onCoreStopped: (fn: typeof stopped) => {
        stopped = fn;
      },
    },
  });
  vi.stubGlobal('document', {
    createElement: () => new Box(),
    createTextNode: (textContent: string) =>
      Object.assign(new Box(), { textContent }),
  });
  const section = new Box();
  mountMcp(section as unknown as HTMLElement);
  section.click('接続を確かめる');
  await Promise.resolve();
  const login = section.find((box) => box.className === 'login')!;
  section.click('ブラウザでログイン');
  expect(loginMcp).toHaveBeenCalledWith('demo');
  expect(login.hidden).toBe(false);
  stopped(CORE_STOPPED);
  expect(login.hidden).toBe(true);
  expect(section.find((box) => box.textContent === CORE_STOPPED)).toBeDefined();
});
