import { afterEach, expect, it, vi } from 'vitest';
import { reportFailure, reportNotice } from '../src/renderer/consult-view';
import type { HomeArgs } from '../src/renderer/home-view';
import type { ListViewDeps } from '../src/renderer/ticket-list-view';
import type { TidyAction } from '../src/renderer/ticket-tidy';
import { mountTickets } from '../src/renderer/tickets';
import type { RunState } from '../src/shared/types';
import { ticket } from './chat-fixtures';

// 操作の失敗がホームの知らせに出て、消えるまでの配線を、本物の mountTickets で確かめる（描画部品は偽物）
class Box extends EventTarget {
  dataset = {};
  classList = { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() };
  children: Box[] = [];
  isConnected = true;
  own = '';
  append(...children: (Box | null)[]) {
    for (const c of children) if (c) this.children.push(c);
  }
  replaceChildren() {
    this.children = [];
  }
  contains = () => false;
  querySelector = () => null;
  setAttribute() {}
  prepend() {}
  remove() {}
  get text(): string {
    return this.own + this.children.map((c) => c.text).join('\n');
  }
}
let list: ListViewDeps;
let home: HomeArgs;
/** ホームが最後に描いた知らせ */
let drawn: string | undefined;
const notice = () =>
  (reportNotice(() => {}) as unknown as Box | null)?.text ?? '';

vi.mock('../src/renderer/ticket-list-view', () => ({
  createTicketListView: (deps: ListViewDeps) => {
    list = deps;
    return { render: vi.fn() };
  },
}));
vi.mock('../src/renderer/ticket-pane', async (original) => ({
  ...(await original<object>()),
  ticketPane: (args: { detail: unknown }) => ({
    root: new Box(),
    detail: args.detail,
    body: {},
    redrawRunNote: vi.fn(),
    redrawActions: vi.fn(),
  }),
}));
vi.mock('../src/renderer/home-view', () => ({
  mountHome: () => ({
    root: new Box(),
    render: (args: HomeArgs) => {
      home = args;
      drawn = notice();
    },
  }),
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

afterEach(() => vi.unstubAllGlobals());
const flush = () => new Promise((r) => setTimeout(r, 0));
const id = 'me/app#1';

async function setup() {
  const tickets = [
    ticket({ needsHuman: false }),
    ticket({ id: 'me/app#2', number: 2, needsHuman: false }),
  ];
  let notify: (s: RunState) => void = () => {};
  const c = { reason: 'A' };
  const refuse = async () => {
    throw new Error(c.reason);
  };
  const twin = {
    getTicket: async (t: string) => ({
      ticket: tickets.find((x) => x.id === t)!,
      comments: [],
      pullRequests: [],
      pullRequestErrors: [],
    }),
    listTickets: async () => tickets,
    overview: async () => ({ config: { repos: ['me/app'], claude: {} } }),
    chatHistory: async () => [],
    runLog: async () => [],
    runState: async () => ({ active: [], last: {} }),
    onRunEvent: vi.fn(),
    onCoreStopped: vi.fn(),
    onRunState: (f: typeof notify) => {
      notify = f;
    },
    runTicket: refuse,
    stopRun: refuse,
  };
  vi.stubGlobal(
    'document',
    Object.assign(new EventTarget(), {
      visibilityState: 'visible',
      createElement: () => new Box(),
      createTextNode: (own: string) => Object.assign(new Box(), { own }),
    }),
  );
  vi.stubGlobal('window', Object.assign(new EventTarget(), { twin }));
  vi.stubGlobal('location', { hash: '', pathname: '', search: '' });
  vi.stubGlobal('history', { replaceState() {} });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} });
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  vi.stubGlobal('setInterval', vi.fn());
  mountTickets(
    new Box() as unknown as HTMLElement,
    new Box() as unknown as HTMLElement,
  );
  await flush();
  return Object.assign(c, {
    notify: (s: RunState) => notify(s),
    openTickets: async () => {
      home.open(id);
      await flush();
    },
    goHome: async () => {
      window.dispatchEvent(new Event('twin:go-home'));
      await flush();
    },
  });
}

it('チケットの画面で断られた理由も、ホームに戻ると最後の理由として見え、動き始めたら消える', async () => {
  const c = await setup();
  home.resume(id);
  await flush();
  expect(drawn).toContain(`${id}: A`);
  await c.openTickets();
  c.reason = 'B';
  list.start(id);
  await flush();
  await c.goHome();
  expect(drawn).toContain(`${id}: B`);
  expect(drawn).not.toContain(`${id}: A`);
  home.stop('me/app#2');
  await flush();
  c.notify({ active: [{ ticket: id, phase: 'running' }], last: {} } as never);
  await flush();
  expect(drawn).not.toContain(id);
  expect(drawn).toContain('me/app#2: B');
});

it('片付けに失敗したあと片付いたら前の理由は消え、印を外せなかった知らせは残る', async () => {
  await setup();
  const failed = (m: string) =>
    reportFailure(id, `${id}: ${m}`, home.consult.redraw);
  const tidy = (run: () => Promise<unknown>, reason?: string) =>
    home.consult.actions.runTidy(
      id,
      { reason, run } as unknown as TidyAction,
      failed,
    );
  const closed = { ...ticket({ needsHuman: false }), state: 'closed' };
  await tidy(() => Promise.reject(new Error('閉じられません')));
  expect(drawn).toContain('閉じられません');
  await tidy(
    async () => ({ ...closed, labelError: '印が残りました' }),
    'not_planned',
  );
  expect(drawn).not.toContain('閉じられません');
  expect(drawn).toContain('印が残りました');
  // 「任せるのをやめる」は閉じない（reason が無い）
  await tidy(async () => ({ ...closed, state: 'open' }));
  expect(drawn).not.toContain(id);
});
