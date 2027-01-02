import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { recordView } from '../src/renderer/record-view';
import { stationRecords } from '../src/renderer/record';
import type { RunEvent } from '../src/shared/types';
import { ticket } from './chat-fixtures';

class Box extends EventTarget {
  children: Box[] = [];
  className = '';
  open = false;
  textContent = '';
  parent?: Box;
  dataset: { key?: string } = {};
  focus = vi.fn();
  setAttribute(name: string, value: string) {
    if (name === 'open') this.open = true;
    if (name === 'data-key') this.dataset.key = value;
  }
  contains(item: Box | undefined): boolean {
    return !!item && (item === this || this.contains(item.parent));
  }
  get isConnected(): boolean {
    return this.parent?.isConnected ?? this.className === 'rec';
  }
  querySelector(selector: string): Box | undefined {
    for (const child of this.children) {
      if (selector === `[data-key="${child.dataset.key}"]`) return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
  }
  append(...items: Box[]) {
    for (const item of items) item.parent = this;
    this.children.push(...items);
  }
  removeChild(item: Box) {
    item.parent = undefined;
    this.children.splice(this.children.indexOf(item), 1);
  }
  insertBefore(item: Box, before: Box) {
    if (this.children.includes(item)) this.removeChild(item);
    item.parent = this;
    this.children.splice(this.children.indexOf(before), 0, item);
  }
  find(name: string): Box[] {
    return [
      ...(this.className.split(' ').includes(name) ? [this] : []),
      ...this.children.flatMap((child) => child.find(name)),
    ];
  }
  toggle() {
    this.open = !this.open;
    this.dispatchEvent(new Event('toggle'));
  }
  get content(): string {
    return [
      this.className,
      this.open,
      this.textContent,
      ...this.children.map((c) => c.content),
    ].join('|');
  }
}
beforeEach(() => {
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  vi.stubGlobal('document', {
    createElement: () => new Box(),
    createTextNode: (textContent: string) =>
      Object.assign(new Box(), { textContent }),
  });
});
afterEach(() => vi.unstubAllGlobals());

const event = (kind: RunEvent['kind'], text: string): RunEvent => ({
  ticket: 'me/app#1',
  stage: 'implementation',
  kind,
  text,
  at: '2027-01-01T00:00:00Z',
});
const setup = (initial: RunEvent[]) => {
  let events = initial;
  let running = true;
  const current = ticket();
  const openState = new Map<string, boolean>();
  const draw = () => {
    const view = recordView({
      ticketId: 'me/app#1',
      kind: 'feature',
      records: () => stationRecords(current, [], events),
      markOf: () => 'working',
      running: () => running,
      asking: false,
      started: true,
      failed: () => false,
      openState,
    });
    return { root: view.root as unknown as Box, redraw: view.redraw };
  };
  const view = draw();
  return {
    root: view.root,
    draw,
    current,
    update(next: RunEvent[], active = true) {
      events = next;
      running = active;
      view.redraw();
      expect(view.root.content).toEqual(draw().root.content);
    },
  };
};

it('発言と道具を追記し、先頭から落ちた分を除いて行と要約を保つ', () => {
  const a = event('agent', '調べます'),
    b = event('tool', 'Read'),
    c = event('tool', 'Edit'),
    d = event('agent', '確認しました');
  const { root, update } = setup([a, b]);
  const thought = root.find('thought')[0];
  const tools = root.find('tools')[0];
  const summary = tools.children[0];
  const line = root.find('ev-tool')[0];
  update([a, b, c]);
  expect(root.find('thought')[0] === thought).toBe(true);
  expect(root.find('ev-tool')[0] === line).toBe(true);
  expect(root.find('tools')[0].children[0] === summary).toBe(true);
  expect(tools.open).toBe(true);
  update([b, c, d]);
  expect(root.find('ev-tool')[0] === line).toBe(true);
  expect(tools.open).toBe(false);
  update([c, d, event('info', '続き')], false);
  expect(root.find('now')).toHaveLength(0);
  update([
    event('agent', '復元'),
    { ...event('stage', '次へ'), stage: 'review' },
  ]);
  expect(root.find('now-thought')[0].content).toContain('復元');
});

it('同時刻の別の道具に開閉を移さず、まとまりの先頭が落ちても選択を保つ', () => {
  const a = event('agent', '前'),
    b = event('tool', 'Read'),
    c = event('tool', 'Read'),
    d = event('agent', '後'),
    e = event('tool', 'Read');
  const { root, update, draw } = setup([a, b, c, d, e]);
  const [first, last] = root.find('tools');
  first.toggle();
  last.toggle();
  update([b, c, d, e, event('tool', 'Edit')]);
  expect(root.find('tools').map((t) => t.open)).toEqual([true, false]);
  update([c, d, e]);
  expect(
    draw()
      .root.find('tools')
      .map((t) => t.open),
  ).toEqual([true, false]);
  update([e, event('agent', '完了'), event('tool', 'Read')]);
  expect(root.find('tools').map((t) => t.open)).toEqual([false, true]);
});

it('本人が道具を開き直したら、過去になっても開いたままにする', () => {
  const tool = event('tool', 'Read');
  const { root, update } = setup([tool]);
  const [group] = root.find('tools');
  group.toggle();
  group.toggle();
  update([tool, event('agent', '完了')]);
  expect(root.find('tools')[0].open).toBe(true);
});

it('段階の移動と実行の停止・再開で現在の発言が切り替わる', () => {
  const past = event('agent', '実装中');
  const next: RunEvent = { ...event('agent', 'レビュー中'), stage: 'review' };
  const { current, root, update } = setup([past]);
  current.stage = 'review';
  update([past, next]);
  expect(root.find('now-thought')[0].content).toContain('レビュー中');
  update([past, next], false);
  expect(root.find('now')).toHaveLength(0);
  update([past, next]);
  expect(root.find('now-thought')[0].content).toContain('レビュー中');
});

it('追記では、残る行も段階も外さない（外すと折り返しの計算が全部やり直しになる）', () => {
  const rows = [
    event('agent', '調べます'),
    event('tool', 'Read'),
    event('agent', '直します'),
    event('tool', 'Edit'),
  ];
  const { root, update } = setup(rows);
  const [body] = root.find('rec-body');
  const kept = [
    ...root.find('thought'),
    ...root.find('tools'),
    ...root.find('rec-item'),
    body,
  ].slice(1);
  const removed = vi.spyOn(Box.prototype, 'removeChild');
  const inserted = vi.spyOn(Box.prototype, 'insertBefore');
  update([...rows.slice(1), event('agent', '終わりました')]);
  const moved = [...removed.mock.calls, ...inserted.mock.calls].map(
    ([item]) => item,
  );
  removed.mockRestore();
  inserted.mockRestore();
  expect(moved.length).toBeGreaterThan(0);
  for (const row of kept) expect(moved.includes(row)).toBe(false);
  expect(root.find('rec-body')[0] === body).toBe(true);
});

it('開閉の知らせが届く前に行が増えても、本人の開閉を保つ', () => {
  const rows = [event('tool', 'Read')];
  const { root, update } = setup(rows);
  root.find('tools')[0]!.open = false;
  update([...rows, event('tool', 'Edit')]);
  expect(root.find('tools')[0]!.open).toBe(false);
});

it('作り直した見出しと「詳細」、残った道具の要約に、フォーカスを戻す', () => {
  const past = event('agent', '実装中');
  const rows: RunEvent[] = [
    past,
    { ...event('tool', 'Read'), stage: 'review' },
  ];
  const { current, root, update } = setup([past]);
  current.stage = 'review';
  update(rows);
  const targets = [
    () => root.find('rec-head').find((h) => h.dataset.key)!,
    () => root.find('now-raw')[0]!.children[0]!,
    () => root.find('tools')[0]!.children[0]!,
  ];
  for (const target of targets) {
    const before = target();
    expect(before.dataset.key).toBeTruthy();
    vi.stubGlobal(
      'document',
      Object.assign(Object.create(document), { activeElement: before }),
    );
    rows.push({ ...event('tool', 'Edit'), stage: 'review' });
    update([...rows]);
    expect(target().focus).toHaveBeenCalledWith({ preventScroll: true });
  }
});
