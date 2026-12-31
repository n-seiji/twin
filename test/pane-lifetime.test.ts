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
