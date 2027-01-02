import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mountTickets } from '../src/renderer/tickets';
import { ticket, comment, ESCALATION_BODY } from './chat-fixtures';
import type { Ticket } from '../src/shared/types';

// 起動時の先読みの配線だけを、mountTickets を通して確かめる。描画は代わりのものにする。
const render = vi.hoisted(() => vi.fn());
vi.mock('../src/renderer/home-view', () => ({
  mountHome: () => ({ root: new Box(), render }),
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
  classList = { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() };
  parentElement: Box | null = null;
  hidden = false;
  append() {}
  replaceChildren() {}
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

const KEY = 'twin.consultIds';
const saved = new Map<string, string>();
beforeEach(() => {
  vi.useFakeTimers();
  saved.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open(list: Promise<Ticket[]>, view = 'home') {
  const waiting = ticket({ needsHuman: true });
  const getTicket = vi.fn(async () => ({
    ticket: waiting,
    pullRequests: [],
    pullRequestErrors: [],
    comments: [
      comment({
        body: ESCALATION_BODY,
        byTwin: true,
        marker: { kind: 'escalation', attrs: { reason: 'design' } },
      }),
    ],
  }));
  const twin = {
    getTicket,
    listTickets: () => list,
    overview: async () => ({ config: { repos: ['me/app'], claude: {} } }),
    chatHistory: async () => [],
    runLog: async () => [],
    runState: async () => ({ active: [], last: {} }),
    onRunEvent: vi.fn(),
    onCoreStopped: vi.fn(),
    onRunState: vi.fn(),
  };
  saved.set('twin.view', view);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => saved.set(k, v),
    removeItem: (k: string) => saved.delete(k),
  });
  vi.stubGlobal(
    'document',
    Object.assign(new EventTarget(), {
      visibilityState: 'visible',
      createElement: () => new Box(),
      createTextNode: () => new Box(),
    }),
  );
  vi.stubGlobal('window', Object.assign(new EventTarget(), { twin }));
  vi.stubGlobal('location', { hash: '' });
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  vi.stubGlobal('setInterval', vi.fn());
  mountTickets(
    new Box() as unknown as HTMLElement,
    new Box() as unknown as HTMLElement,
  );
  await vi.advanceTimersByTimeAsync(100);
  return { getTicket, waiting };
}

it('ホームで起動すると、一覧を待つ間に前回の相談を読み、一覧が届いても読み直さない', async () => {
  const list = Promise.withResolvers<Ticket[]>();
  saved.set(KEY, '["me/app#1"]');
  const { getTicket, waiting } = await open(list.promise);
  expect(getTicket.mock.calls).toEqual([['me/app#1']]);
  list.resolve([waiting]);
  await vi.advanceTimersByTimeAsync(0);
  expect(getTicket).toHaveBeenCalledTimes(1);
  expect(render.mock.lastCall?.[0].queue[0].id).toContain('me/app#1');
});

it('一覧が先に届いたとき、ホームでないときは先読みしない', async () => {
  saved.set(KEY, '["me/app#9"]');
  const shown = await open(Promise.resolve([ticket({ needsHuman: true })]));
  expect(shown.getTicket).not.toHaveBeenCalledWith('me/app#9');
  saved.set(KEY, '["me/app#9"]');
  const other = await open(new Promise(() => {}), 'tickets');
  expect(other.getTicket).not.toHaveBeenCalled();
});

it('ホームに出した相談を覚え、無くなったら消す', async () => {
  const { waiting } = await open(
    Promise.resolve([ticket({ needsHuman: true })]),
  );
  expect(saved.get(KEY)).toBe(JSON.stringify([waiting.id]));
  await open(Promise.resolve([]));
  expect(saved.has(KEY)).toBe(false);
});
