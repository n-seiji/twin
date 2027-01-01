import { afterEach, expect, it, vi } from 'vitest';
import { mountTickets } from '../src/renderer/tickets';
import type { ListViewDeps } from '../src/renderer/ticket-list-view';
import type { PaneArgs } from '../src/renderer/ticket-pane';
import { ticketHash } from '../src/renderer/view-state';
import { ticket, comment, ESCALATION_BODY } from './chat-fixtures';
import type { RunState } from '../src/shared/types';

// 描画部品を代え、選択・読み取り・イベントの配線は mountTickets を通す。
let select: ListViewDeps['select'];
vi.mock('../src/renderer/ticket-list-view', () => ({
  createTicketListView: (deps: ListViewDeps) => {
    select = deps.select;
    return { render: vi.fn() };
  },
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
vi.mock('../src/renderer/home-view', () => ({ mountHome: () => ({}) }));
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
afterEach(() => vi.unstubAllGlobals());
const flush = () => new Promise((r) => setTimeout(r, 0));
async function setup() {
  const first = ticket({ needsHuman: true });
  let list = [first, ticket({ id: 'me/app#2', number: 2 })];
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
  const twin = {
    getTicket,
    listTickets: async () => list,
    overview: async () => ({ config: { repos: ['me/app'], claude: {} } }),
    chatHistory: async () => [],
    runLog: async () => [],
    runState: async () => ({ active: [], last: {} }),
    onRunEvent: vi.fn(),
    onCoreStopped: vi.fn(),
    onRunState: (fn: typeof notify) => {
      notify = fn;
    },
  };
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    createElement: () => new Box(),
    createTextNode: () => new Box(),
  });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { twin }));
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
    compose(type: string) {
      pane.dispatchEvent(
        Object.defineProperty(new Event(type), 'target', { value: current() }),
      );
    },
    change() {
      list = [{ ...first, title: '更新後', updatedAt: '2026-12-08T00:00:00Z' }];
    },
    remove() {
      list = list.slice(1);
    },
    async refresh() {
      window.dispatchEvent(new Event('focus'));
      await flush();
    },
    async manual() {
      tools.children[1]!.dispatchEvent(new Event('click'));
      await flush();
    },
    async run(active: boolean) {
      notify({
        active: active ? [{ ticket: first.id, phase: 'running' }] : [],
        last: {},
      });
      await flush();
    },
    async visible(on: boolean) {
      doc.visibilityState = on ? 'visible' : 'hidden';
      doc.dispatchEvent(new Event('visibilitychange'));
      await flush();
    },
  };
}

it('変換中の一覧更新は確定してから面に反映する', async () => {
  const ui = await setup();
  ui.compose('compositionstart');
  ui.change();
  await ui.refresh();
  expect(ui.shown()?.detail.ticket.title).not.toBe('更新後');
  ui.compose('compositionend');
  await flush();
  expect(ui.shown()?.detail.ticket.title).toBe('更新後');
});

it('変換中の課題が消えて確定通知が来なくても次の課題を表示する', async () => {
  const ui = await setup();
  ui.compose('compositionstart');
  ui.remove();
  await ui.refresh();
  expect(ui.shown()).toBeUndefined();
  select('me/app#2');
  await flush();
  expect(ui.shown()?.detail.ticket.number).toBe(2);
});

it('非表示中の停止は復帰時に反映する', async () => {
  const ui = await setup();
  await ui.run(true);
  expect(ui.shown()?.state).toBe('running');
  await ui.visible(false);
  await ui.run(false);
  expect(ui.shown()?.state).toBe('running');
  await ui.visible(true);
  expect(ui.shown()?.state).toBe('owner');
});

it('非表示中に面で読まない相談は一覧が取得する', async () => {
  const ui = await setup();
  await ui.visible(false);
  ui.change();
  ui.getTicket.mockClear();
  window.dispatchEvent(new Event('twin:config'));
  await flush();
  expect(ui.getTicket).toHaveBeenCalledTimes(1);
  expect(ui.shown()?.detail.ticket.title).not.toBe('更新後');
});

it('停止直後の読み取りに失敗しても同じ詳細の手動更新で相談に戻る', async () => {
  const ui = await setup();
  await ui.run(true);
  ui.getTicket.mockRejectedValueOnce(Error('失敗'));
  await ui.run(false);
  expect(ui.shown()?.state).toBe('running');
  await ui.manual();
  expect(ui.shown()?.state).toBe('owner');
});
