import { afterEach, expect, it, vi } from 'vitest';
import { replyBox } from '../src/renderer/reply-box';
import type { ReplyFlow } from '../src/renderer/reply-flow';
import { replacePane, type Pane } from '../src/renderer/ticket-pane';

afterEach(() => vi.unstubAllGlobals());

it('通知なしで相談の面を開閉しても購読を残さず、同じ欄を使い回す間は購読を保つ', () => {
  vi.stubGlobal('document', {
    createElement: () => ({
      append() {},
      setAttribute() {},
      addEventListener() {},
    }),
    createTextNode: (text: string) => text,
  });
  const listeners = new Set<unknown>();
  const flow = {
    state: () => ({ phase: { kind: 'idle' } }),
    subscribe(listener: unknown) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as ReplyFlow;
  let pane: Pane | undefined;
  for (let i = 0; i < 20; i++) {
    const box = replyBox(flow, '返事を書く', 'pane');
    const next = { consult: { box } } as Pane;
    pane = replacePane(pane, next);
    expect(listeners.size).toBe(2);
    pane = replacePane(pane, { ...next });
    expect(listeners.size).toBe(2);
    // 相談の表示だけ作り直しても、同じ欄なら生かす
    pane = replacePane(pane, { consult: { ...next.consult } } as Pane);
    expect(listeners.size).toBe(2);
    pane = replacePane(pane, undefined);
    expect(listeners.size).toBe(0);
  }
});

it('書く行から移った後の Enter リピートは改行も送信もしない', () => {
  const events = new Map<string, (event: object) => void>();
  const input = {
    value: '途中',
    append() {},
    setAttribute() {},
    addEventListener(k: string, f: (e: object) => void) {
      events.set(k, f);
    },
  };
  vi.stubGlobal('document', {
    createElement: (tag: string) =>
      tag === 'textarea'
        ? input
        : { append() {}, setAttribute() {}, addEventListener() {} },
    createTextNode: (text: string) => text,
  });
  const submit = vi.fn();
  const flow = {
    state: () => ({ phase: { kind: 'idle' } }),
    subscribe: () => () => {},
    submit,
  } as unknown as ReplyFlow;
  const box = replyBox(flow, '返事', 'home');
  const preventDefault = vi.fn();
  const enter = events.get('keydown')!;
  enter({ key: 'Enter', repeat: true, preventDefault });
  expect(preventDefault).toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  enter({ key: 'Enter', repeat: false, preventDefault });
  expect(submit).toHaveBeenCalledWith('途中', undefined, { place: 'home' });
  box.dispose();
});
