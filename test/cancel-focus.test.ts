import { afterEach, describe, expect, it, vi } from 'vitest';
import { replyBox } from '../src/renderer/reply-box';
import { createBand } from '../src/renderer/review-band';
import type { ReplyFlow } from '../src/renderer/reply-flow';

class Node {
  textContent = '';
  value = '';
  hidden = false;
  children: (Node | string)[] = [];
  on = new Map<string, (e: object) => void>();
  focus = vi.fn();
  requestSubmit = vi.fn();
  constructor(readonly tag: string) {}
  append(...children: (Node | string)[]) {
    this.children.push(...children);
  }
  replaceChildren() {}
  setAttribute() {}
  addEventListener(type: string, f: (e: object) => void) {
    this.on.set(type, f);
  }
}
afterEach(() => vi.unstubAllGlobals());

const setup = (make: (flow: ReplyFlow) => unknown) => {
  const nodes: Node[] = [];
  vi.stubGlobal('document', {
    createElement: (tag: string) => {
      const node = new Node(tag);
      nodes.push(node);
      return node;
    },
    createTextNode: (text: string) => text,
  });
  const cancel = vi.fn(async () => {});
  make({
    state: () => ({ phase: { kind: 'idle' } }),
    subscribe: () => () => {},
    cancel,
  } as unknown as ReplyFlow);
  const tag = (name: string) => nodes.find((n) => n.tag === name)!;
  return {
    cancel,
    input: tag('textarea'),
    form: tag('form'),
    button: nodes.find((n) => n.children.includes('取り消す'))!,
  };
};
const band = (flow: ReplyFlow) =>
  createBand({} as Parameters<typeof createBand>[0], flow);

describe('「取り消す」を押したあと', () => {
  it.each([
    ['ホームと面', (flow: ReplyFlow) => replyBox(flow, '返事', 'home')],
    ['PR を見る', band],
  ])('ボタンは消えるので、%s の入力にフォーカスを移す', (_, make) => {
    const ui = setup(make);
    ui.button.on.get('click')!({});
    expect(ui.cancel).toHaveBeenCalledOnce();
    expect(ui.input.focus).toHaveBeenCalledOnce();
  });

  it('Enter を押し続けても、移った先の「PR を見る」の入力から送り直さない', () => {
    const ui = setup(band);
    const enter = ui.input.on.get('keydown')!;
    const preventDefault = vi.fn();
    enter({ key: 'Enter', repeat: true, preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(ui.form.requestSubmit).not.toHaveBeenCalled();
    enter({ key: 'Enter', repeat: false, preventDefault });
    expect(ui.form.requestSubmit).toHaveBeenCalledOnce();
  });
});
