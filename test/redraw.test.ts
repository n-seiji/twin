import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  entryViews,
  type ConversationDeps,
} from '../src/renderer/conversation-view';
import { syncRows } from '../src/renderer/dom';
import type { ChatEntry } from '../src/renderer/reply-flow';
import { ticket } from './chat-fixtures';

class Box extends EventTarget {
  children: Box[] = [];
  constructor(readonly tag = '') {
    super();
  }
  className = '';
  textContent = '';
  append(...nodes: (Box | string)[]) {
    for (const node of nodes) {
      if (typeof node === 'string') continue;
      node.remove();
      node.parent = this;
      this.children.push(node);
    }
  }
  setAttribute() {}
  querySelector(selector: string): Box | undefined {
    if (selector === this.tag) return this;
    if (this.className.split(' ').includes(selector.slice(1))) return this;
    for (const child of this.children) {
      const match = child.querySelector(selector);
      if (match) return match;
    }
  }
  parent?: Box;
  get lastElementChild() {
    return this.children.at(-1);
  }
  remove() {
    this.parent?.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = undefined;
  }
  replaceWith(node: Box) {
    const parent = this.parent!;
    node.remove();
    parent.children.splice(parent.children.indexOf(this), 1, node);
    node.parent = parent;
    this.parent = undefined;
  }
  get content(): string {
    return JSON.stringify([
      this.className,
      this.textContent,
      this.children.map((c) => c.content),
    ]);
  }
}

beforeEach(() => {
  vi.stubGlobal('document', {
    createElement: (tag: string) => new Box(tag),
    createTextNode: (textContent: string) =>
      Object.assign(new Box(), { textContent }),
  });
});
afterEach(() => vi.unstubAllGlobals());

const chat = (text: string): ChatEntry => ({
  kind: 'chat',
  local: false,
  message: { role: 'assistant', at: '', text },
});
it('ホームだけで同じ発言を再利用し、差し替えた発言と参照先の変化を反映する', () => {
  const tickets = [ticket()];
  const deps = {
    tickets: () => tickets,
    open: vi.fn(),
  } as unknown as ConversationDeps;
  const cache = new WeakMap();
  const first = chat('以前');
  const ref = chat('確認 #1');
  const [a, b, c] = entryViews([first, ref, chat('前')], deps, cache);
  const [same, link, changed] = entryViews(
    [first, ref, chat('後')],
    deps,
    cache,
  );
  expect(same === a).toBe(true);
  expect(link === b).toBe(true);
  expect(changed === c).toBe(false);
  expect((changed as unknown as Box).content).toContain('後');
  expect(entryViews([first], deps)[0] === a).toBe(false);
  expect(link.querySelector('.chat-ref')).toBeTruthy();
  tickets.push(ticket({ id: 'me/other#1', repo: 'me/other' }));
  const next = entryViews([first, ref], deps, cache);
  expect(next[0] === a).toBe(true);
  expect(next[1].querySelector('.chat-ref')).toBeFalsy();
});

it('押すものがある発言（全文、提案、方針）は使い回さない', () => {
  const deps = {
    tickets: () => [],
    open: vi.fn(),
    flow: { state: () => ({ phase: { kind: 'busy' } }) },
  } as unknown as ConversationDeps;
  const long = chat('長い文\n'.repeat(9));
  long.message.role = 'user';
  const proposal = chat('手順を変えます');
  proposal.message.proposal = {
    id: 'p',
    kind: 'feature',
    before: ['implementation'],
    after: ['implementation'],
    status: 'applied',
  } as unknown as ChatEntry['message']['proposal'];
  const direction = {
    ...chat('どの選択肢ですか'),
    direction: { target: { key: 'k' }, place: 'home' },
  } as unknown as ChatEntry;
  const cache = new WeakMap();
  for (const e of [long, proposal, direction])
    expect(
      entryViews([e], deps, cache)[0] === entryViews([e], deps, cache)[0],
    ).toBe(false);
});

it('違う行だけを差し替え、同じ行は親から外さない', () => {
  const parent = new Box();
  const rows = ['a', 'b', 'c', 'd', 'e'].map((t) => new Box(t));
  const [a, b, c, d, e] = rows as [Box, Box, Box, Box, Box];
  const sync = (...next: Box[]) => {
    syncRows(
      parent as unknown as Element,
      next as unknown as readonly Element[],
    );
    expect(parent.children.map((x) => x.tag)).toEqual(next.map((x) => x.tag));
  };
  sync(a, b, c);
  const moved = [a, c].map((x) => vi.spyOn(x, 'remove'));
  sync(a, d, c);
  sync(a, d, c, e);
  for (const spy of moved) expect(spy).not.toHaveBeenCalled();
  sync(c, a, e);
  sync(b, c, a, d, e);
  sync(e, d);
  sync();
});
