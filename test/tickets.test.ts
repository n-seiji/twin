import { afterEach, expect, it, vi } from 'vitest';
import { consultationView, replyTarget } from '../src/renderer/consult-view';
import type { ListGroup } from '../src/renderer/ticket-list';
import { mountTickets } from '../src/renderer/tickets';
import type { ListViewDeps } from '../src/renderer/ticket-list-view';
import type { PaneArgs } from '../src/renderer/ticket-pane';
import { ticketHash } from '../src/renderer/view-state';
import { ticket, comment, ESCALATION_BODY } from './chat-fixtures';
import type { RunState } from '../src/shared/types';

// 描画部品を代え、選択・読み取り・イベントの配線は mountTickets を通す。
const render = vi.fn<(view: { groups: ListGroup[] }) => void>();
vi.mock('../src/renderer/place-shown', () => ({ isShownAt: () => true }));
let select: ListViewDeps['select'];
vi.mock('../src/renderer/ticket-list-view', () => ({
  createTicketListView: (deps: ListViewDeps) => {
    select = deps.select;
    return { render };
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
    answered: vi.fn(),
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
  dataset = {};
  setAttribute(key: string, value: string) {
    if (key === 'data-focus' && value === 'answer:1')
      clickAnswer = () => this.dispatchEvent(new Event('click'));
  }
}
let clickAnswer: (() => void) | undefined;
afterEach(() => {
  clickAnswer = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const flush = () => new Promise((r) => setTimeout(r, 0));
async function setup(bundle = false) {
  const first = ticket({ needsHuman: true });
  let list = [first, ticket({ id: 'me/app#2', number: 2, needsHuman: bundle })];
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

  const active: RunState['active'] = [];
  const start = async (id: string) => {
    // core は投稿後、送信の結果を返す前に実行状態を知らせる。
    list = list.map((t) => (t.id === id ? { ...t, title: '更新後' } : t));
    active.push({ ticket: id, phase: 'running' });
    notify({ active: [...active], last: {} });
  };
  const twin = {
    runTicket: start,
    answerTicket: vi.fn(start),
    sendTypedReply: vi.fn(start),
    interpretReply: async () => ({
      kind: 'direction',
      interpretationId: 'i',
      understood: '直す',
    }),
    getTicket,
    listTickets: vi.fn(async () => list),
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
    listTickets: twin.listTickets,
    answerTicket: twin.answerTicket,
    sendTypedReply: twin.sendTypedReply,
    notify: (s: RunState) => notify(s),
    list,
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

const consultationOf = (tickets: ReturnType<typeof ticket>[]) => ({
  tickets,
  id: 'c',
  group: 'merge' as const,
  closed: false,
  why: '',
  deferred: false,
});
const rows = () => render.mock.lastCall![0].groups.flatMap((g) => g.rows);

it.each(['文', 'ボタン', '一括', '続き'])(
  '%s の開始と終了でそれぞれ最新の一覧を一度読む',
  async (mode) => {
    const h = await setup(mode === '一括');
    const { consult, start } = h.shown()!;
    const tickets = h.list.slice(0, mode === '一括' ? 2 : 1);
    const c = consultationOf(tickets);
    const read = h.listTickets.mockClear();
    // 通知ごとの取得は成功し、余分に読み直した場合だけ失敗する。
    const original = read.getMockImplementation()!;
    for (const _ticket of tickets) read.mockImplementationOnce(original);
    read.mockRejectedValue(new Error('追加の取得に失敗'));
    if (mode === '続き') start();
    else if (mode === '文') {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      await consult.flow.submit('直す', replyTarget(c, consult), {
        place: 'pane',
      });
      await vi.advanceTimersByTimeAsync(5000);
      vi.useRealTimers();
    } else {
      consultationView(c, consult, {
        place: 'home',
        box: { focus: vi.fn(), prefill: vi.fn() },
      });
      clickAnswer!();
    }
    await flush();
    expect.soft(read).toHaveBeenCalledTimes(tickets.length);
    expect
      .soft(rows().filter((r) => r.ticket.title === '更新後'))
      .toHaveLength(tickets.length);
    read.mockClear().mockImplementation(original);
    h.change();
    await h.run(false);
    expect(read).toHaveBeenCalledTimes(1);
    expect(rows().map((r) => r.ticket.updatedAt)).toEqual([
      '2026-12-08T00:00:00Z',
    ]);
  },
);

it('開始時の一覧が終了後に届いても、終了通知のあとに取得した一覧を残す', async () => {
  const h = await setup();
  const slow = Promise.withResolvers<typeof h.list>();
  h.listTickets.mockClear().mockReturnValueOnce(slow.promise);
  await h.run(true);
  h.change();
  await h.run(false);
  slow.resolve(h.list);
  await flush();
  expect(h.listTickets).toHaveBeenCalledTimes(2);
  expect(rows().map((r) => r.ticket.title)).toEqual(['更新後']);
});

it('一括の一部を送れなければ、送った側でも一覧を読み直す', async () => {
  const h = await setup(true);
  const { consult } = h.shown()!;
  const send = h.answerTicket.getMockImplementation()!;
  h.answerTicket
    .mockImplementationOnce(send)
    .mockRejectedValueOnce(new Error('送れない'));
  h.listTickets.mockClear();
  consultationView(consultationOf(h.list), consult, {
    place: 'home',
    box: { focus: vi.fn(), prefill: vi.fn() },
  });
  clickAnswer!();
  await flush();
  expect(h.answerTicket).toHaveBeenCalledTimes(2);
  // 送れた 1 件の通知と、送った側の 1 回
  expect(h.listTickets).toHaveBeenCalledTimes(2);
});

it('打った返答を送れたら、一覧や詳細の取得を待たずに相談を外す', async () => {
  const h = await setup();
  const { consult } = h.shown()!;
  const waiting = () =>
    render.mock
      .lastCall![0].groups.filter((g) =>
        g.rows.some((r) => r.ticket.id === 'me/app#1'),
      )
      .map((g) => g.id);
  const before = waiting();
  h.listTickets.mockReturnValue(new Promise(() => {}));
  // 詳細が届いても一覧を描き直すので、こちらも返さない
  h.getTicket.mockReturnValue(new Promise(() => {}));
  // 投稿のあとに止められて、実行中にならない場合
  h.sendTypedReply.mockImplementation(async () =>
    h.notify({ active: [], last: {} }),
  );
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await consult.flow.submit(
    '直す',
    replyTarget(consultationOf(h.list.slice(0, 1)), consult),
    { place: 'pane' },
  );
  await vi.advanceTimersByTimeAsync(5000);
  vi.useRealTimers();
  await flush();
  expect(waiting()).not.toEqual(before);
});
