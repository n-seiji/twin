import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { TwinApi } from '../src/shared/types';

async function loadRenderer() {
  vi.resetModules();
  const ipcRenderer = Object.assign(new EventEmitter(), { invoke: vi.fn() });
  const exposeInMainWorld = vi.fn<(name: string, api: TwinApi) => void>();
  vi.doMock('electron', () => ({
    contextBridge: { exposeInMainWorld },
    ipcRenderer,
  }));
  await import('../src/preload');
  const [, api] = exposeInMainWorld.mock.calls[0]!;

  return {
    read() {
      const reply = Promise.withResolvers<void>();
      ipcRenderer.invoke.mockReturnValueOnce(reply.promise);
      const onMerge = vi.fn();
      const done = api.getTicket('me/app#1', onMerge);
      const [, , requestId] = ipcRenderer.invoke.mock.lastCall!;
      return { requestId, onMerge, reply, done };
    },
    notify(requestId: string, reason: string) {
      ipcRenderer.emit('twin:mergeAsk', {}, requestId, reason);
    },
  };
}

describe('getTicket のマージ相談の通知', () => {
  it.each([
    { when: '同じ課題を続けて読むとき', reload: false },
    { when: '画面を再読み込みして同じ課題を読むとき', reload: true },
  ])('$when、前の通知を新しい読み取りに渡さない', async ({ reload }) => {
    const first = await loadRenderer();
    const old = first.read();
    const current = reload ? await loadRenderer() : first;
    const next = current.read();

    current.notify(old.requestId, 'merge');
    expect(next.onMerge).not.toHaveBeenCalled();
    old.reply.resolve();
    await old.done;

    current.notify(next.requestId, 'merge_head');
    expect(next.onMerge.mock.calls).toEqual([['merge_head']]);
    next.reply.resolve();
    await next.done;
    current.notify(next.requestId, 'merge');
    expect(next.onMerge).toHaveBeenCalledTimes(1);
  });

  it('読み取りに失敗したあとも通知を受け取らない', async () => {
    const renderer = await loadRenderer();
    const read = renderer.read();
    read.reply.reject(new Error('失敗'));
    await expect(read.done).rejects.toThrow('失敗');

    renderer.notify(read.requestId, 'merge');
    expect(read.onMerge).not.toHaveBeenCalled();
  });
});
