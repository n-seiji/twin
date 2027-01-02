import { afterEach, expect, it, vi } from 'vitest';
import { replyBox } from '../src/renderer/reply-box';
import type { ReplyFlow } from '../src/renderer/reply-flow';
import { mountTickets } from '../src/renderer/tickets';
import { ticket } from './chat-fixtures';

// 一覧を開いてもホームを残すので、隠れたホームに触れないことを、配線を通して確かめる。
const mocks = vi.hoisted(() => ({
  home: undefined as unknown as Box,
  render: vi.fn(),
  target: undefined as unknown as () => { connected: boolean },
  preview: vi.fn(),
  listeners: [] as ((change: string) => void)[],
}));
vi.mock('../src/renderer/home-view', () => ({
  mountHome: () => {
    mocks.home = new Box();
    return { root: mocks.home, render: mocks.render };
  },
}));
vi.mock('../src/renderer/conversation-view', async (original) => ({
  ...(await original<object>()),
  updateChatPreview: mocks.preview,
}));
vi.mock('../src/renderer/reply-flow', async (original) => ({
  ...(await original<object>()),
  createReplyFlow: () => ({
    state: () => ({ phase: { kind: 'idle' }, entries: [], preview: '途中' }),
    subscribe: (f: (change: string) => void) => {
      mocks.listeners.push(f);
      return () => {};
    },
    recheck: vi.fn(),
    leave: vi.fn(),
    loadHistory: vi.fn(),
  }),
}));
vi.mock('../src/renderer/dictation', () => ({
  startMicrophone: vi.fn(),
  createDictation: (deps: { target: typeof mocks.target }) => {
    mocks.target = deps.target;
    return { check() {}, dispose() {} };
  },
}));
vi.mock('../src/renderer/ticket-list-view', () => ({
  createTicketListView: () => ({ render: vi.fn() }),
}));
vi.mock('../src/renderer/pane-resize', () => ({ paneResizeHandle: vi.fn() }));
vi.mock('../src/renderer/new-task-form', () => ({
  newTaskForm: () => ({
    setRepos: vi.fn(),
    setAutonomy: vi.fn(),
    keepSelection: () => true,
  }),
}));
vi.mock('../src/renderer/review-wiring', () => ({
  createReviewWiring: () => ({
    isOpen: () => false,
    close: vi.fn(),
    ran: vi.fn(),
    refresh: vi.fn(),
    surface: vi.fn(),
  }),
}));

class Box extends EventTarget {
  dataset = {};
  classList = { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() };
  parentElement?: Box;
  children: Box[] = [];
  inert = false;
  isConnected = true;
  append(...nodes: unknown[]) {
    for (const node of nodes)
      if (node instanceof Box) {
        node.remove();
        node.parentElement = this;
        this.children.push(node);
      }
  }
  replaceChildren() {
    for (const child of this.children) child.parentElement = undefined;
    this.children = [];
  }
  prepend() {}
  remove() {
    const at = this.parentElement?.children.indexOf(this) ?? -1;
    if (at >= 0) this.parentElement!.children.splice(at, 1);
    this.parentElement = undefined;
  }
  contains(node: unknown): boolean {
    return node === this || this.children.some((child) => child.contains(node));
  }
  closest(selector: string): Box | undefined {
    if (selector === '[inert]' && this.inert) return this;
    return this.parentElement?.closest(selector);
  }
  querySelector() {
    return null;
  }
  querySelectorAll() {
    return [];
  }
  setAttribute() {}
}
const stubDocument = () =>
  vi.stubGlobal(
    'document',
    Object.assign(new EventTarget(), {
      visibilityState: 'visible',
      createElement: () => new Box(),
      createTextNode: () => '',
    }),
  );
afterEach(() => vi.unstubAllGlobals());

it('一覧ではホームを残して触れなくし、ホームに戻ると使えるようにする', async () => {
  stubDocument();
  const twin = {
    listTickets: async () => [ticket()],
    getTicket: () => new Promise(() => {}),
    overview: async () => ({ config: { repos: ['me/app'], claude: {} } }),
    chatHistory: async () => [],
    runLog: async () => [],
    runState: async () => ({ active: [], last: {} }),
    onRunEvent: vi.fn(),
    onCoreStopped: vi.fn(),
    onRunState: vi.fn(),
  };
  vi.stubGlobal('window', Object.assign(new EventTarget(), { twin }));
  vi.stubGlobal('location', { hash: '' });
  vi.stubGlobal('setInterval', vi.fn());
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  const root = new Box();
  mountTickets(
    new Box() as unknown as HTMLElement,
    root as unknown as HTMLElement,
  );
  await new Promise((r) => setTimeout(r, 0));
  const preview = () => {
    for (const f of mocks.listeners) f('preview');
    return mocks.preview.mock.lastCall![0];
  };
  expect(mocks.home.inert).toBe(false);
  expect(preview()).toBe(mocks.home);

  mocks.render.mock.lastCall![0].open('me/app#1');
  expect(root.contains(mocks.home)).toBe(true);
  expect(mocks.home.inert).toBe(true);
  // 途中の返事は、見えている側にだけ出す
  const list = preview();
  expect(list).not.toBe(mocks.home);
  expect(root.contains(list)).toBe(true);

  window.dispatchEvent(new Event('twin:go-home'));
  expect(mocks.home.inert).toBe(false);
  expect(root.contains(list)).toBe(false);
});

it('隠れたホームの入力欄には、声の入力を続けない', () => {
  stubDocument();
  const flow = {
    state: () => ({ phase: { kind: 'idle' } }),
    subscribe: () => () => {},
  } as unknown as ReplyFlow;
  const box = replyBox(flow, '返事', 'home');
  const home = new Box();
  home.append(box.root);
  expect(mocks.target().connected).toBe(true);
  home.inert = true;
  expect(mocks.target().connected).toBe(false);
});
