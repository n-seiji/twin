import { afterEach, expect, it, vi } from 'vitest';
import { consultationView, replyTarget } from '../src/renderer/consult-view';
import type { ListGroup } from '../src/renderer/ticket-list';
import { mountTickets } from '../src/renderer/tickets';
import type { ListViewDeps } from '../src/renderer/ticket-list-view';
import type { PaneArgs } from '../src/renderer/ticket-pane';
import { ticketHash } from '../src/renderer/view-state';
import { ticket, comment, ESCALATION_BODY } from './chat-fixtures';
import type { RunState, TicketDetail } from '../src/shared/types';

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
vi.mock('../src/renderer/ticket-pane', async (original) => {
  const real = await original<typeof import('../src/renderer/ticket-pane')>();
  function renderReal(args: PaneArgs) {
    const pane = real.ticketPane(args);
    Object.assign(pane.root, { args });
    return pane;
  }
  return {
    ...real,
    ticketPane: (args: PaneArgs) =>
      args.detail.ticket.needsHuman
        ? {
            root: Object.assign(new Box(), { args }),
            phase: args.phase,
            detail: args.detail,
            body: {},
            redrawRunNote: vi.fn(),
          }
        : renderReal(args),
  };
});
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
const openReview =
  vi.fn<(id: string, detail: TicketDetail, back: () => void) => void>();
vi.mock('../src/renderer/review-wiring', () => ({
  createReviewWiring: () => ({
    open: openReview,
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
  constructor(
    readonly tag = '',
    private value = '',
  ) {
    super();
  }
  className = '';
  set textContent(text: string) {
    this.replaceChildren();
    this.value = text;
  }
  get textContent(): string {
    return this.value + this.children.map((c) => c.textContent).join('');
  }
  all(): Box[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
  focus() {
    Object.assign(document, { activeElement: this });
  }
  tabIndex?: number;
  removeAttribute(key: string) {
    if (key === 'tabindex') this.tabIndex = undefined;
  }
  scrollIntoView = vi.fn();
  closest() {
    return null;
  }
  isConnected = true;
  append(child: Box) {
    this.children.push(child);
  }
  replaceChildren() {
    for (const child of this.all().slice(1)) child.isConnected = false;
    this.children = [];
  }
  prepend(...nodes: Box[]) {
    this.children.unshift(...nodes);
  }
  remove() {}
  contains(node: Box) {
    return this.all().includes(node);
  }
  querySelector(selector: string) {
    if (selector.startsWith('[data-focus='))
      return (
        this.all().find((n) =>
          selector.startsWith(`[data-focus="${n.dataset.focus}"]`),
        ) ?? null
      );
    return (
      this.all().find(
        (n) => n.dataset.key && selector === `[data-key="${n.dataset.key}"]`,
      ) ?? null
    );
  }
  dataset: Record<string, string> = {};
  setAttribute(key: string, value: string) {
    if (key === 'tabindex') this.tabIndex = Number(value);
    if (key === 'data-key') this.dataset.key = value;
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
  let stop: (message: string) => void;
  const config = { repos: ['me/app'], claude: {} };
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
    overview: async () => ({ config }),
    chatHistory: async () => [],
    runLog: async () => [],
    runState: async () => ({ active: [], last: {} }),
    onRunEvent: vi.fn(),
    onCoreStopped: (fn: typeof stop) => {
      stop = fn;
    },
    onRunState: (fn: typeof notify) => {
      notify = fn;
    },
  };
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    createElement: (tag: string) => new Box(tag),
    createTextNode: (text: string) => new Box('', text),
  });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  vi.stubGlobal('MouseEvent', CustomEvent);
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
    stop: (message: string) => stop(message),
    list,
    getTicket,
    pane,
    listBox: root.children[0]!.children[0]!,
    config,
    shown: () => pane.children.find((child) => child.args)?.args,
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

async function openUnread(keyboard = false) {
  const ui = await setup();
  const second = ui.list[1]!;
  const pending =
    Promise.withResolvers<Awaited<ReturnType<typeof ui.getTicket>>>();
  ui.getTicket.mockReturnValueOnce(pending.promise);
  select(second.id, keyboard);
  const control = (label: string) =>
    ui.pane
      .all()
      .find((n) => ['button', 'a'].includes(n.tag) && n.textContent === label);
  return {
    ...ui,
    second,
    control,
    fail: () => pending.reject(Error('通信失敗')),
    finish: (change: Partial<TicketDetail> = {}) =>
      pending.resolve({
        ticket: second,
        comments: [],
        pullRequests: [],
        pullRequestErrors: [],
        ...change,
      }),
  };
}

it('マウスで開いても面へ移さず、キーで開いた面も押せば本文を操作できる', async () => {
  const { pane, second } = await openUnread();
  expect(document.activeElement).not.toBe(pane);
  expect(pane.tabIndex).toBeUndefined();
  select(second.id, true);
  expect(pane.tabIndex).toBe(-1);
  pane.dispatchEvent(new Event('pointerdown'));
  expect(pane.tabIndex).toBeUndefined();
});

it('本文をキーで読んでいる間に描き直しても、本文のフォーカスを保つ', async () => {
  const { pane, second, finish, notify } = await openUnread();
  finish();
  await flush();
  select(second.id, true);
  const body = () => pane.all().find((n) => n.className === 'pane-body')!;
  pane.dispatchEvent(Object.assign(new Event('keydown'), { key: ' ' }));
  const before = body();
  expect(document.activeElement).toBe(before);
  notify({ active: [{ ticket: second.id, phase: 'running' }], last: {} });
  await flush();
  expect(body()).not.toBe(before);
  expect(document.activeElement).toBe(body());
});

it.each([true, false])(
  'キーで閉じたら元の行、無ければ絞り込みへ戻す（行あり %s）',
  async (present) => {
    const { listBox, control, second } = await openUnread(true);
    const filter = new Box('button');
    filter.dataset.focus = 'filter:all';
    listBox.append(filter);
    const row = new Box('button');
    row.dataset.focus = 'row:' + second.id;
    if (present) listBox.append(row);
    const target = present ? row : filter;
    control('閉じる')!.dispatchEvent(new CustomEvent('click', { detail: 0 }));
    expect(document.activeElement).toBe(target);
    expect(target.scrollIntoView).toHaveBeenCalled();
  },
);

it('マウスで閉じても一覧を動かさない', async () => {
  const { listBox, control, second } = await openUnread(true);
  const row = new Box('button');
  row.dataset.focus = 'row:' + second.id;
  listBox.append(row);
  control('閉じる')!.dispatchEvent(new CustomEvent('click', { detail: 1 }));
  expect(document.activeElement).not.toBe(row);
  expect(row.scrollIntoView).not.toHaveBeenCalled();
});

it('PR から戻ると開いたボタンに戻り、消えていれば面に戻る', async () => {
  const { pane, shown } = await setup();
  const opener = new Box('button');
  pane.append(opener);
  opener.focus();
  shown()!.openReview();
  const back = openReview.mock.lastCall![2];
  new Box().focus();
  back();
  expect(document.activeElement).toBe(opener);
  shown()!.openReview();
  pane.replaceChildren();
  new Box().focus();
  openReview.mock.lastCall![2]();
  expect(document.activeElement).toBe(pane);
});

it('キーで開いた面は詳細が届いてもフォーカスを保つ', async () => {
  const { pane, finish } = await openUnread(true);
  expect(document.activeElement).toBe(pane);
  finish();
  await flush();
  expect(document.activeElement).toBe(pane);
});

it('詳細が届いても、面の外に移したフォーカスを奪わない', async () => {
  const { finish } = await openUnread(true);
  const other = new Box('button');
  other.focus();
  finish();
  await flush();
  expect(document.activeElement).toBe(other);
});

it('初めて開くと一覧の情報と読み込み中だけを出す', async () => {
  const { pane, second } = await openUnread();
  expect(pane.textContent).toContain('app#2');
  expect(pane.textContent).toContain(second.title);
  expect(pane.textContent).toContain('読み込み中…');
  expect(pane.textContent).not.toContain(second.body);
  expect(pane.all().map((n) => n.className)).toEqual(
    expect.arrayContaining(['ki', 'pane-line']),
  );
  expect(
    pane
      .all()
      .filter((n) => ['button', 'select', 'a'].includes(n.tag))
      .map((n) => n.textContent),
  ).toEqual(['Issue', '閉じる']);
});

it.each(['Issue', '閉じる'])(
  '詳細が届いたら操作を出し、%s のフォーカスを保つ',
  async (label) => {
    const { control, finish, pane, second } = await openUnread();
    const before = control(label);
    expect(before).toBeDefined();
    before!.focus();
    finish();
    await flush();
    expect(pane.textContent).toContain(second.body);
    expect(control('続きを進める')).toBeDefined();
    expect(pane.textContent).not.toContain('読み込み中');
    expect(document.activeElement).toBe(control(label));
  },
);

it('読めなければ頭を残し、理由を出して次の選択で読み直す', async () => {
  const { pane, fail, second, getTicket } = await openUnread();
  fail();
  await flush();
  expect(pane.textContent).toContain('app#2');
  expect(pane.textContent).toContain('通信失敗');
  expect(pane.textContent).not.toContain('読み込み中');
  getTicket.mockClear();
  select(second.id);
  expect(getTicket.mock.calls[0]?.[0]).toBe(second.id);
});

it('別の課題に移ったら遅れて届いた詳細を出さない', async () => {
  const { pane, finish, shown } = await openUnread();
  expect(pane.textContent).toContain('app#2');
  select('me/app#1');
  finish();
  await flush();
  expect(shown()?.detail.ticket.number).toBe(1);
  expect(pane.textContent).not.toContain('app#2');
});

it('一覧にない課題では読み込み中だけを出す', async () => {
  const { getTicket, pane } = await setup();
  getTicket.mockReturnValueOnce(new Promise(() => {}));
  select('me/app#3');
  expect(pane.textContent).toBe('読み込み中…');
});

it('読み込み中に閉じると、詳細が届いても開き直さない', async () => {
  const { control, finish, pane } = await openUnread();
  control('閉じる')!.dispatchEvent(new Event('click'));
  finish();
  await flush();
  expect(pane.textContent).toBe('チケットを選ぶと、ここに詳細が出ます');
});

it('詳細が届いても番号と題の並びは変えず、種類と PR は題の下に出す', async () => {
  const { pane, finish, second } = await openUnread();
  const byClass = (name: string) =>
    pane.all().find((n) => n.className === name)!;
  const top = () =>
    byClass('pane-head')
      .children.slice(0, 2)
      .map((n) => [n.className, n.textContent]);
  const before = top();
  expect(before.map(([name]) => name)).toEqual(['pane-meta', 'ticket-title']);
  const pull = (repo: string) => ({
    repo,
    head: 'twin/2',
    number: 7,
    title: 'PR',
    url: `https://github.com/${repo}/pull/7`,
    state: 'open' as const,
    body: '',
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    checks: 'passing' as const,
    updatedAt: second.updatedAt,
  });
  finish({
    ticket: { ...second, kind: 'bug', state: 'closed' },
    pullRequests: [pull('me/app'), pull('me/web')],
  });
  await flush();
  expect(top()).toEqual(before);
  const line = byClass('prio-line').all();
  expect(line.some((n) => n.tag === 'select')).toBe(true);
  expect(line.some((n) => n.textContent === '閉じています')).toBe(true);
  const links = line.filter((n) => n.textContent === 'PR #7' && n.tag === 'a');
  // 別のリポジトリの同じ番号の PR とは、別のものとしてフォーカスを戻す
  expect(new Set(links.map((n) => n.dataset.key)).size).toBe(2);
});

it('読み込み中に実行の状態が変わっても「閉じる」のフォーカスを保つ', async () => {
  const { control, notify, second } = await openUnread();
  const before = control('閉じる')!;
  before.focus();
  notify({ active: [{ ticket: second.id, phase: 'running' }], last: {} });
  await flush();
  expect(control('閉じる')).not.toBe(before);
  expect(document.activeElement).toBe(control('閉じる'));
});

it('読み込み中に core が止まったら、段階の線も止まった状態に描き直す', async () => {
  const { pane, notify, getTicket, second, stop } = await openUnread();
  const marks = () => pane.all().filter((n) => /\bworking\b/.test(n.className));
  getTicket.mockReturnValueOnce(new Promise(() => {}));
  notify({ active: [{ ticket: second.id, phase: 'running' }], last: {} });
  await flush();
  expect(marks()).not.toEqual([]);
  getTicket.mockRejectedValueOnce(Error('core が止まりました'));
  stop('core が止まりました');
  await flush();
  expect(marks()).toEqual([]);
  expect(pane.textContent).toContain('core が止まりました');
});

it('扱うリポジトリが 0 件になったら、開いていたチケットの面も外す', async () => {
  const { pane, config, refresh, shown } = await setup();
  expect(shown()).toBeDefined();
  const replaceState = vi.fn();
  vi.stubGlobal('history', { replaceState });
  config.repos = [];
  await refresh();
  expect(pane.textContent).toBe('チケットを選ぶと、ここに詳細が出ます');
  expect(replaceState).toHaveBeenCalledTimes(1);
  expect(replaceState.mock.calls[0]![2]).not.toContain('me/app');
});
