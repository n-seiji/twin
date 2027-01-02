import { afterEach, expect, it, vi } from 'vitest';
import { replyBox } from '../src/renderer/reply-box';
import type { ReplyFlow } from '../src/renderer/reply-flow';

let insert!: (text: string) => void;
vi.mock('../src/renderer/dictation', () => ({
  startMicrophone: vi.fn(),
  createDictation: (deps: { insert: typeof insert }) => {
    insert = deps.insert;
    return { check() {}, dispose() {}, toggle: vi.fn() };
  },
}));

class Node extends EventTarget {
  value = '';
  children: unknown[] = [];
  focus = vi.fn();
  constructor(readonly tag: string) {
    super();
  }
  append(...children: unknown[]) {
    this.children.push(...children);
  }
  replaceChildren() {}
  setAttribute() {}
  setRangeText(text: string) {
    this.value += text;
  }
  contains(node: unknown): boolean {
    return (
      node === this ||
      this.children.some((c) => c instanceof Node && c.contains(node))
    );
  }
}
afterEach(() => vi.unstubAllGlobals());

function setup() {
  const nodes: Node[] = [];
  const doc = {
    body: new Node('body'),
    activeElement: undefined as Node | undefined,
    createElement: (tag: string) => {
      const node = new Node(tag);
      nodes.push(node);
      return node;
    },
    createTextNode: (text: string) => text,
  };
  vi.stubGlobal('document', doc);
  const setDraft = vi.fn();
  replyBox(
    {
      state: () => ({ phase: { kind: 'idle' } }),
      subscribe: () => () => {},
      draft: () => '',
      setDraft,
    } as unknown as ReplyFlow,
    '返事',
    'home',
  );
  const tag = (name: string) => nodes.find((n) => n.tag === name)!;
  return { doc, setDraft, input: tag('textarea'), button: tag('button') };
}

it('声を文字にしている間に別の欄へ移っていたら、文だけ入れてフォーカスを奪わない', () => {
  const ui = setup();
  ui.doc.activeElement = new Node('input');
  insert('進めて');
  expect(ui.setDraft).toHaveBeenCalledWith('', '進めて');
  expect(ui.input.focus).not.toHaveBeenCalled();
});

it.each(['どこにも無い', '欄の中のボタン'])(
  'フォーカスが%sときは、声の文を入れた欄に戻す',
  (where) => {
    const ui = setup();
    ui.doc.activeElement = where === 'どこにも無い' ? ui.doc.body : ui.button;
    insert('進めて');
    expect(ui.input.focus).toHaveBeenCalledOnce();
  },
);
