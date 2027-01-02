import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const child = Object.assign(new EventEmitter(), {
  postMessage: vi.fn(),
  kill: vi.fn(),
});
const app = Object.assign(new EventEmitter(), {
  quit: vi.fn(),
  whenReady: async () => {},
  getPath: () => '/fake',
  getAppPath: () => '/fake',
  commandLine: { appendSwitch: vi.fn() },
});
const send = vi.fn();
const removeChildView = vi.fn();
const close = vi.fn();
const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
const invoke = (name: string, ...args: unknown[]) =>
  handlers.get('twin:' + name)!(null, ...args);

const credentials = vi.fn(async () => ({}));
vi.mock('../src/main/secrets', () => ({
  getAuthCredentials: credentials,
}));
vi.mock('electron', () => ({
  app,
  utilityProcess: { fork: () => child },
  ipcMain: {
    handle: (name: string, fn: () => Promise<unknown>) =>
      handlers.set(name, fn),
  },
  session: {
    defaultSession: {
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
    },
  },
  BrowserWindow: class extends EventEmitter {
    webContents = { send, setWindowOpenHandler: vi.fn() };
    contentView = { addChildView: vi.fn(), removeChildView };
    loadFile() {}
    isDestroyed() {
      return false;
    }
  },
  WebContentsView: class {
    webContents = { loadURL: async () => {}, close };
    setBounds() {}
  },
}));

const stopped = '裏側の処理が止まりました';
const warn = vi.fn();
beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(warn);
  vi.stubGlobal('MAIN_WINDOW_VITE_NAME', 'test');
  vi.stubGlobal('MAIN_WINDOW_VITE_DEV_SERVER_URL', undefined);
  vi.stubEnv('TWIN_CDP_PORT', '12345');
  await import('../src/main');
});
afterEach(() => {
  child.removeAllListeners();
  app.removeAllListeners();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
const ready = () => child.emit('message', { type: 'ready' });
const expectStopped = async (requests: Promise<unknown>[]) => {
  const results = await Promise.race([
    Promise.allSettled(requests),
    new Promise((resolve) => setImmediate(() => resolve('応答待ちが残った'))),
  ]);
  expect(results).toEqual(
    requests.map(() => ({
      status: 'rejected',
      reason: expect.objectContaining({
        message: expect.stringContaining(stopped),
      }),
    })),
  );
};

it('起動前に終了すると ready 待ちとそれ以降の要求が失敗する', async () => {
  const requests = [invoke('overview'), invoke('startLogin')];
  child.emit('exit', 1);
  await expectStopped([
    ...requests,
    invoke('runChecks'),
    invoke('getLoginStatus'),
  ]);
  expect(child.postMessage).not.toHaveBeenCalled();
});

it('応答待ちをすべて失敗させ、プレビューを閉じ、送り直さない', async () => {
  ready();
  const requests = [
    invoke('runChecks'),
    invoke('getLoginStatus'),
    invoke('logout'),
    invoke('saveConfig', {}),
    invoke('answerTicket', 'a', 'b'),
    invoke('createTicket', 'demo/app', 'a', 'b'),
  ];
  await vi.waitFor(() => expect(child.postMessage).toHaveBeenCalledTimes(6));
  child.emit('exit', 1);
  await expectStopped(requests);
  for (const request of requests.slice(3))
    await expect(request).rejects.toThrow(/可能性/);
  expect(removeChildView).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith(
    'twin:coreStopped',
    expect.stringContaining(stopped),
  );
  await expectStopped(
    [
      'overview',
      'runChecks',
      'logout',
      'startLogin',
      'submitLoginCode',
      'cancelLogin',
      'loginMcp',
    ].map((name) => invoke(name)),
  );
  expect(child.postMessage).toHaveBeenCalledTimes(6);
});

it('正常な応答は要求ごとに返す', async () => {
  ready();
  child.postMessage
    .mockImplementationOnce(({ requestId }) =>
      child.emit('message', {
        type: 'rpcResult',
        requestId,
        ok: true,
        value: 42,
      }),
    )
    .mockImplementationOnce(({ requestId }) =>
      child.emit('message', {
        type: 'loginStatus',
        requestId,
        status: { loggedIn: false },
      }),
    )
    .mockImplementationOnce(({ requestId }) =>
      child.emit('message', { type: 'checksDone', requestId, results: [] }),
    );
  await expect(invoke('overview')).resolves.toBe(42);
  await expect(invoke('getLoginStatus')).resolves.toEqual({ loggedIn: false });
  await expect(invoke('runChecks')).resolves.toEqual([]);
});

it.each(['before-quit', 'window-all-closed'])(
  '%s の後は警告も通知も出さない',
  (event) => {
    app.emit(event);
    child.emit('exit', 0);
    expect(warn).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledTimes(event === 'before-quit' ? 1 : 0);
  },
);

it('保存に対する通常のエラーはそのまま返す', async () => {
  ready();
  child.postMessage.mockImplementationOnce(({ requestId }) =>
    child.emit('message', {
      type: 'rpcResult',
      requestId,
      ok: false,
      error: '保存できません',
    }),
  );
  await expect(invoke('saveConfig', {})).rejects.toThrow('保存できません');
});

it('ready の直後、送信前に終了したら送らない', async () => {
  ready();
  const requests = [
    invoke('saveDefinitions'),
    invoke('runChecks'),
    invoke('startLogin'),
  ];
  child.emit('exit', 1);
  await expectStopped(requests);
  expect(child.postMessage).not.toHaveBeenCalled();
});

it('終了後の要求は認証情報を読まずに失敗する', async () => {
  ready();
  child.emit('exit', 1);
  await expectStopped([
    invoke('answerTicket'),
    invoke('listTickets'),
    invoke('runChecks'),
  ]);
  expect(credentials).not.toHaveBeenCalled();
});

it.each([
  ['sendTypedReply', '返答は届いている可能性があります'],
  ['saveDefinitions', '保存は済んでいる可能性があります'],
  ['openPullRequestAndContinue', 'PR は出ている可能性があります'],
  ['applyRouteProposal', '手順は変わっている可能性があります'],
])('%s の応答前の停止では結果を断定しない', async (method, note) => {
  ready();
  const request = invoke(method, 'a', 'b');
  await vi.waitFor(() => expect(child.postMessage).toHaveBeenCalledOnce());
  child.emit('exit', 1);
  await expect(request).rejects.toThrow(note);
});

it.each(['起動待ち', '応答待ち'])(
  'アプリ終了時は%sを失敗で返さない',
  async (phase) => {
    if (phase === '応答待ち') ready();
    const failed = vi.fn();
    void invoke('overview').catch(failed);
    if (phase === '応答待ち')
      await vi.waitFor(() => expect(child.postMessage).toHaveBeenCalledOnce());
    app.emit('before-quit');
    child.emit('exit', 0);
    await new Promise((resolve) => setImmediate(resolve));
    expect(failed).not.toHaveBeenCalled();
  },
);
