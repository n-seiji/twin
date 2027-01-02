import { afterEach, expect, it, vi } from 'vitest';
import { mountTickets } from '../src/renderer/tickets';
import type { PaneArgs } from '../src/renderer/ticket-pane';
import { ticketHash } from '../src/renderer/view-state';
import { ticket, comment, ESCALATION_BODY } from './chat-fixtures';
import { replyTarget } from '../src/renderer/consult-view';
import type { HomeArgs } from '../src/renderer/home-view';
import { COUNTDOWN_SECONDS, type ReplyFlow } from '../src/renderer/reply-flow';
import { CORE_STOPPED, type RunState } from '../src/shared/types';

vi.mock('../src/renderer/ticket-list-view', () => ({
  createTicketListView: () => ({ render: vi.fn() }),
}));
vi.mock('../src/renderer/ticket-pane', async (original) => ({
  ...(await original<object>()),
  ticketPane: (args: PaneArgs) => ({
    root: Object.assign(new Box(), { args }),
    phase: args.phase,
    detail: args.detail,
    body: {},
    redrawRunNote: vi.fn(),
  }),
}));
let flow: ReplyFlow;
let home: HomeArgs;
vi.mock('../src/renderer/home-view', () => ({
  mountHome: (reply: ReplyFlow) => {
    flow = reply;
    return {
      root: new Box(),
      input: new Box(),
      render: (args: HomeArgs) => {
        home = args;
      },
    };
  },
}));
vi.mock('../src/renderer/on-screen', () => ({ onScreen: () => true }));
vi.mock('../src/renderer/pane-resize', () => ({ paneResizeHandle: vi.fn() }));
vi.mock('../src/renderer/new-task-form', () => ({
  newTaskForm: () => ({
    setRepos: vi.fn(),
    setAutonomy: vi.fn(),
    keepSelection: (id: string | undefined, list: { id: string }[]) =>
      !id || list.some((t) => t.id === id),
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
  textContent = '';
  classList = { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() };
  children: Box[] = [];
  args?: PaneArgs;
  isConnected = true;
  append(child: Box) {
    this.children.push(child);
  }
  replaceChildren() {
    for (const child of this.children) child.isConnected = false;
    this.children = [];
  }
  prepend() {}
  remove() {}
  contains() {
    return false;
  }
  querySelector() {
    return null;
  }
  setAttribute() {}
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const flush = () => new Promise((r) => setTimeout(r, 0));
async function setup() {
  const first = ticket({ needsHuman: true });
  const list = [first];
  let notify!: (s: RunState) => void;
  const getTicket = vi.fn(async (id: string) => ({
    ticket: list.find((t) => t.id === id)!,
    pullRequests: [],
    pullRequestErrors: [],
    comments: [
      comment({
        body: ESCALATION_BODY,
        byTwin: true,
        marker: { kind: 'escalation', attrs: { reason: 'merge' } },
      }),
    ],
  }));
  const sending = Promise.withResolvers<void>();
  const twin = {
    interpretReply: async () => ({
      kind: 'direction',
      interpretationId: 'held',
      understood: '読みました',
    }),
    sendTypedReply: vi.fn(() => sending.promise),
    cancelTypedReply: async () => {},
    getTicket,
    listTickets: async () => list,
    overview: vi.fn(async () => ({
      config: { repos: ['me/app'], claude: {} },
    })),
    chatHistory: async () => [],
    runLog: async () => [],
    runState: async () => ({ active: [], last: {} }),
    onRunEvent: vi.fn(),
    onCoreStopped: (fn: typeof stopped) => {
      stopped = fn;
    },
    onRunState: (fn: typeof notify) => {
      notify = fn;
    },
  };
  let stopped!: (message: string) => void;
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    createElement: () => new Box(),
    createTextNode: () => new Box(),
  });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { twin }));
  vi.stubGlobal('localStorage', { setItem: vi.fn() });
  vi.stubGlobal('location', { hash: ticketHash(first.id) });
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  vi.stubGlobal('setInterval', vi.fn());
  const tools = new Box();
  const root = new Box();
  mountTickets(tools as unknown as HTMLElement, root as unknown as HTMLElement);
  await flush();
  const pane = root.children[0]!.children.at(-1)!;
  const current = () => pane.children[0]!;
  expect(current().args?.state).toBe('owner');
  return {
    getTicket,
    shown: () => current().args,
    listStatus: () => tools.children[0]!.textContent,
    twin,
    sending,
    stopped,
    async refresh() {
      window.dispatchEvent(new Event('focus'));
      await flush();
    },
    async run(active: boolean) {
      notify({
        active: active ? [{ ticket: first.id, phase: 'running' }] : [],
        last: {},
      });
      await flush();
    },
  };
}

it('core が止まると再取得せずに実行中の表示を解除する', async () => {
  const ui = await setup();
  await ui.run(true);
  expect(ui.shown()?.state).toBe('running');
  ui.getTicket.mockClear();
  ui.stopped('裏側の処理が止まりました');
  expect(ui.shown()?.phase).toBeUndefined();
  expect(ui.shown()?.state).not.toBe('running');
  expect(ui.shown()?.failed()).toBe(true);
  expect(ui.listStatus()).toBe('裏側の処理が止まりました');
  expect(ui.shown()?.runNote()).toBe('裏側の処理が止まりました');
  expect(ui.getTicket).not.toHaveBeenCalled();
  window.dispatchEvent(new Event('twin:go-home'));
  expect(home.runState.last['me/app#1']).toBe('failed');
});

const sendFromHome = async () => {
  const ui = await setup();
  window.dispatchEvent(new Event('twin:go-home'));
  const current = () =>
    home.queue?.[0] && replyTarget(home.queue[0], home.consult);
  const target = current();
  expect(target?.consultationId).toBe(1);
  vi.useFakeTimers();
  const text = 'このまま進めてください';
  await flow.submit(text, target, { place: 'home' });
  await vi.advanceTimersByTimeAsync(COUNTDOWN_SECONDS * 1000);
  expect(ui.twin.sendTypedReply).toHaveBeenCalledOnce();
  return { ui, current, target, text };
};

it('ホームで文の送信中に core が止まっても、相談とその入力欄の下書きを残す', async () => {
  const { ui, current, target, text } = await sendFromHome();
  ui.twin.overview.mockRejectedValue(new Error(CORE_STOPPED));
  ui.getTicket.mockRejectedValue(new Error(CORE_STOPPED));
  ui.stopped(CORE_STOPPED);
  ui.sending.reject(
    new Error('返答は届いている可能性があります。' + CORE_STOPPED),
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(flow.state().phase.kind).toBe('idle');
  expect(current()).toEqual(target);
  expect(flow.draft(current()!.key)).toBe(text);
  expect(ui.twin.sendTypedReply).toHaveBeenCalledOnce();
});

it('通信失敗で再取得できない間は古い相談を返答先にしない', async () => {
  const { ui, current, target, text } = await sendFromHome();
  ui.twin.overview.mockRejectedValue(new Error('オフライン'));
  ui.sending.reject(new Error('通信が切れました'));
  await vi.advanceTimersByTimeAsync(0);
  expect(current()).toBeUndefined();
  expect(flow.draft(target!.key)).toBe(text);
  expect(ui.twin.sendTypedReply).toHaveBeenCalledOnce();
});

it.each([
  [CORE_STOPPED, CORE_STOPPED],
  ['オフライン', ''],
])(
  '停止通知後に一覧の再取得が「%s」で失敗したときの案内',
  async (message, expected) => {
    const ui = await setup();
    ui.stopped(CORE_STOPPED);
    expect(ui.listStatus()).toBe(CORE_STOPPED);
    ui.twin.overview
      .mockClear()
      .mockRejectedValue(
        new Error(
          "Error invoking remote method 'twin:overview': Error: " + message,
        ),
      );
    await ui.refresh();
    expect(ui.twin.overview).toHaveBeenCalledWith('cached');
    expect(ui.listStatus()).toBe(expected);
  },
);

it.each([
  ['成功', async () => []],
  [
    '失敗',
    async () => {
      throw new Error('オフライン');
    },
  ],
])(
  '一覧の取得が%sし、種類を待つ間に停止しても案内を残す',
  async (_, listTickets) => {
    const ui = await setup();
    const pending = Promise.withResolvers<never>();
    const definitions = vi.fn(() => pending.promise);
    Object.assign(ui.twin, { definitions, listTickets });
    await ui.refresh();
    expect(definitions).toHaveBeenCalledOnce();
    ui.stopped(CORE_STOPPED);
    pending.reject(new Error(CORE_STOPPED));
    await flush();
    expect(ui.listStatus()).toBe(CORE_STOPPED);
  },
);

it('設定を読んでいる途中に停止しても、失敗を設定の画面に届ける', async () => {
  const ui = await setup();
  const pending = Promise.withResolvers<never>();
  ui.twin.overview.mockReturnValue(pending.promise);
  const seen = vi.fn();
  window.addEventListener('twin:overview', (e) =>
    seen((e as CustomEvent).detail),
  );
  await ui.refresh();
  ui.stopped(CORE_STOPPED);
  pending.reject(new Error(CORE_STOPPED));
  await flush();
  expect(seen).toHaveBeenCalledExactlyOnceWith({ error: CORE_STOPPED });
});
