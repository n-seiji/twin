import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  session,
  shell,
  utilityProcess,
  WebContentsView,
  type UtilityProcess,
} from 'electron';
import {
  clearAgentAppKey,
  getAuthCredentials,
  getAuthView,
  saveAgentAppKey,
  updateAuth,
} from './main/secrets';
import { allowCheck, allowRequest } from './main/permissions';
import { checkSamples } from './main/transcribe-input';
import { PREVIEW_FIXTURE_URL } from './main/preview-fixture';
import type { Definitions } from './shared/definitions';
import {
  CORE_STOPPED,
  PREVIEW_TITLE,
  type AuthSettingsUpdate,
  type CheckId,
  type CheckResult,
  type ClaudeLoginStatus,
  type CoreEvent,
  type CloseReason,
  type CoreRequest,
  type CoreRpc,
  type CoreRpcMethod,
  type TicketKind,
  type TwinConfig,
  type McpAddRequest,
} from './shared/types';

const SPIKE_REPORT = process.argv.includes('--spike-report');

// 画面に出さないブラウザ（WebContentsView）に Playwright が CDP で接続できるようにするのは、TWIN_CDP_PORT を付けたときだけ。
// 普段から開けると、エージェントがアプリの画面を外から操作し、確認に答えられてしまう。
// ポート 0 なら空いている番号を割り当て、Chromium が書く DevToolsActivePort から読む。待ち受けは 127.0.0.1 のみ（Chromium の既定）。
if (process.env.TWIN_CDP_PORT)
  app.commandLine.appendSwitch(
    'remote-debugging-port',
    process.env.TWIN_CDP_PORT,
  );
// コンテナ（root 実行）での動作確認用。普段の Mac では使わない
if (process.env.TWIN_NO_SANDBOX === '1')
  app.commandLine.appendSwitch('no-sandbox');

let mainWindow: BrowserWindow | undefined;
let core: UtilityProcess | undefined;
let coreReady: Promise<void> | undefined;
let quitting = false;

type Pending<T> = {
  resolve: (value: T) => void;
  reject: (error: Error) => void;
  note: string;
};
const pending = new Map<string, Pending<CheckResult[]>>();
const pendingStatus = new Map<string, Pending<ClaudeLoginStatus>>();
const pendingRpc = new Map<string, Pending<unknown>>();

const runningCore = () => {
  if (!core) throw new Error(CORE_STOPPED);
  return core;
};

const credentialsForCore = () => {
  runningCore();
  return getAuthCredentials();
};

const unconfirmed: Partial<Record<CoreRpcMethod, string>> = {
  saveConfig: '保存は済んでいる可能性があります。',
  saveDefinitions: '保存は済んでいる可能性があります。',
  answerTicket: '返答は届いている可能性があります。',
  sendTypedReply: '返答は届いている可能性があります。',
  createTicket: 'Issue は作られている可能性があります。',
  openPullRequestAndContinue: 'PR は出ている可能性があります。',
  applyRouteProposal: '手順は変わっている可能性があります。',
};

const requestFromCore = <T>(
  requests: Map<string, Pending<T>>,
  request: CoreRequest & { requestId: string },
): Promise<T> =>
  new Promise((resolve, reject) => {
    const child = runningCore();
    const note =
      request.type === 'rpc' ? (unconfirmed[request.method] ?? '') : '';
    requests.set(request.requestId, { resolve, reject, note });
    try {
      child.postMessage(request);
    } catch (error) {
      requests.delete(request.requestId);
      reject(error);
    }
  });

function startCore(): void {
  const child = utilityProcess.fork(path.join(__dirname, 'entry.cjs'), [], {
    serviceName: 'twin-core',
    stdio: 'inherit',
    env: {
      ...process.env,
      TWIN_HOME: process.env.TWIN_HOME ?? app.getPath('userData'),
      TWIN_VOICE_MODELS: app.isPackaged
        ? path.join(process.resourcesPath, 'voice-models')
        : path.join(app.getAppPath(), 'assets/voice-models'),
    },
  });
  core = child;
  coreReady = new Promise((resolve, reject) => {
    child.once('exit', (code) => {
      if (quitting) return;
      core = undefined;
      const error = new Error(CORE_STOPPED);
      reject(error);
      for (const requests of [pending, pendingStatus, pendingRpc]) {
        for (const entry of requests.values())
          entry.reject(
            entry.note ? new Error(entry.note + CORE_STOPPED) : error,
          );
        requests.clear();
      }
      if (!mainWindow || mainWindow.isDestroyed()) return;
      console.warn(`[core] exited with code ${code}`);
      mainWindow.webContents.send('twin:coreStopped', CORE_STOPPED);
    });
    child.on('message', (event: CoreEvent) => {
      switch (event.type) {
        case 'ready':
          resolve();
          break;
        case 'checkUpdate':
          mainWindow?.webContents.send('twin:checkUpdate', event.result);
          break;
        case 'checksDone':
          pending.get(event.requestId)?.resolve(event.results);
          pending.delete(event.requestId);
          break;
        case 'loginStatus':
          pendingStatus.get(event.requestId)?.resolve(event.status);
          pendingStatus.delete(event.requestId);
          break;
        case 'login':
          if (event.event.type === 'url') issuedLoginUrls.add(event.event.url);
          mainWindow?.webContents.send('twin:loginEvent', event.event);
          break;
        case 'rpcResult': {
          const p = pendingRpc.get(event.requestId);
          pendingRpc.delete(event.requestId);
          if (event.ok) p?.resolve(event.value);
          else p?.reject(new Error(event.error ?? 'error'));
          break;
        }
        case 'run':
          mainWindow?.webContents.send('twin:runEvent', event.event);
          break;
        case 'mergeAsk':
          mainWindow?.webContents.send(
            'twin:mergeAsk',
            event.requestId,
            event.reason,
          );
          break;
        case 'chatPreview':
          mainWindow?.webContents.send(
            'twin:chatPreview',
            event.id,
            event.text,
          );
          break;
        case 'runState':
          mainWindow?.webContents.send('twin:runState', event.state);
          break;
        case 'log':
          console[event.level](`[core] ${event.message}`);
          break;
      }
    });
  });
  // 最初の要求が届く前に終了することもある。要求側は元の Promise を await する。
  void coreReady.catch(() => {});
}

async function cdpEndpoint(timeoutMs = 5000): Promise<string | undefined> {
  const fixed = process.env.TWIN_CDP_PORT;
  if (!fixed) return undefined;
  if (fixed !== '0') return `http://127.0.0.1:${fixed}`;
  const file = path.join(app.getPath('userData'), 'DevToolsActivePort');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const port = fs.readFileSync(file, 'utf8').split('\n')[0]?.trim();
      if (port) return `http://127.0.0.1:${port}`;
    } catch {
      // まだ書かれていない
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return undefined;
}

/**
 * ブラウザの確認の間だけ、プレビューのページを窓に付ける。常駐させない（renderer プロセスが 1 つ、約 100 MB 増えるため）。
 * 大きさ 0 や窓の外では Playwright が押せない（見えない要素は操作できない）ので、800x600 で付ける。
 * 画面の「確認を実行」は実行中に押せないので、ふつうは同時に 1 つだけ（確認中に窓を閉じて開き直すと、重なりうる）
 */
async function withPreview<T>(
  fn: (preview: WebContentsView) => Promise<T>,
): Promise<T> {
  const win = mainWindow;
  if (!win) throw new Error('窓がありません');
  const view = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      // 付いていない WebContents は描画を止められるので、確認の間は止めない
      backgroundThrottling: false,
    },
  });
  win.contentView.addChildView(view);
  view.setBounds({ x: 0, y: 0, width: 800, height: 600 });
  try {
    await view.webContents.loadURL(PREVIEW_FIXTURE_URL);
    return await fn(view);
  } finally {
    // 確認の途中で窓が閉じられても、view は窓と一緒に消えているので外さない
    if (!win.isDestroyed()) win.contentView.removeChildView(view);
    view.webContents.close();
  }
}

async function runChecks(
  only?: CheckId[],
  beforePreviewClose?: (preview: Electron.WebContents) => Promise<void>,
): Promise<CheckResult[]> {
  await coreReady;
  runningCore();
  const requestId = randomUUID();
  const cdpEndpointUrl = await cdpEndpoint();
  const request: CoreRequest = {
    type: 'runChecks',
    requestId,
    only,
    auth: await credentialsForCore(),
    cdpEndpoint: cdpEndpointUrl,
    previewTitle: PREVIEW_TITLE,
  };
  const send = () => requestFromCore(pending, request);
  // CDP が無いと browser の確認は skipped になるので、プレビューも作らない。
  // 起動時の自動確認（tools と entire）のように、ブラウザを使わない確認でも作らない
  const usesPreview = (!only || only.includes('browser')) && !!cdpEndpointUrl;
  if (!usesPreview) return send();
  return withPreview(async (view) => {
    const results = await send();
    await beforePreviewClose?.(view.webContents);
    return results;
  });
}

async function rpc<M extends CoreRpcMethod>(
  method: M,
  ...params: Parameters<CoreRpc[M]>
): Promise<Awaited<ReturnType<CoreRpc[M]>>> {
  await coreReady;
  const value = await requestFromCore(pendingRpc, {
    type: 'rpc',
    requestId: randomUUID(),
    method,
    params,
  });
  return value as Awaited<ReturnType<CoreRpc[M]>>;
}

async function sendToCore(request: CoreRequest): Promise<void> {
  await coreReady;
  runningCore().postMessage(request);
}

async function requestLoginStatus(
  type: 'loginStatus' | 'logout',
): Promise<ClaudeLoginStatus> {
  await coreReady;
  return requestFromCore(pendingStatus, { type, requestId: randomUUID() });
}

/** core（Claude Code）が出したログインの URL。MCP の認可のページは提供元ごとに違うので、出たものだけ開く */
const issuedLoginUrls = new Set<string>();

/** ログインの URL として開いてよいか（renderer から任意の URL を開かせない） */
function isLoginUrl(url: string): boolean {
  if (issuedLoginUrls.has(url))
    return url.startsWith('https://') || url.startsWith('http://localhost');
  try {
    const u = new URL(url);
    return (
      u.protocol === 'https:' &&
      ['claude.ai', 'claude.com', 'console.anthropic.com'].includes(u.hostname)
    );
  } catch {
    return false;
  }
}

const PACKAGED_INDEX = path.join(
  __dirname,
  `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`,
);
/** 権限を許す画面（本体の画面）の URL。開発では Vite の開発サーバー、配ったアプリでは読み込む index.html */
const OWN_PAGE_URL =
  MAIN_WINDOW_VITE_DEV_SERVER_URL || pathToFileURL(PACKAGED_INDEX).href;

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    title: 'twin',
    // 上のバーは出さない。信号機のボタンは、左の帯の上の余白に重ねる（style.css の .side）
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    show: !SPIKE_REPORT || process.env.TWIN_SHOW === '1',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // リンク（href="#"）を中クリックすると、同じ画面の窓がもう 1 枚開く。click の preventDefault では止まらない
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    void win.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    void win.loadFile(PACKAGED_INDEX);
  }
  return win;
}

ipcMain.handle('twin:getAuthSettings', () => getAuthView());
ipcMain.handle(
  'twin:updateAuthSettings',
  (_event, update: AuthSettingsUpdate) => updateAuth(update),
);
/** PEM の秘密鍵は 2 KB ほど。大きなファイルを読まないための上限 */
const MAX_KEY_FILE_BYTES = 16 * 1024;
ipcMain.handle('twin:loadAgentAppKey', async () => {
  const picked = await dialog.showOpenDialog({
    title: '分身用の GitHub App の秘密鍵（.pem）',
    properties: ['openFile'],
    filters: [{ name: '秘密鍵', extensions: ['pem'] }],
  });
  const file = picked.filePaths[0];
  if (picked.canceled || !file) return undefined;
  if (fs.statSync(file).size > MAX_KEY_FILE_BYTES)
    throw new Error('秘密鍵のファイルとしては大きすぎます');
  return saveAgentAppKey(fs.readFileSync(file, 'utf8'));
});
ipcMain.handle('twin:clearAgentAppKey', () => clearAgentAppKey());
ipcMain.handle('twin:runChecks', (_event, only?: CheckId[]) => runChecks(only));
ipcMain.handle('twin:getLoginStatus', () => requestLoginStatus('loginStatus'));
ipcMain.handle('twin:startLogin', () => sendToCore({ type: 'loginStart' }));
ipcMain.handle('twin:submitLoginCode', (_event, code: string) =>
  sendToCore({ type: 'loginCode', code: String(code) }),
);
ipcMain.handle('twin:cancelLogin', () => sendToCore({ type: 'loginCancel' }));
ipcMain.handle('twin:logout', () => requestLoginStatus('logout'));
ipcMain.handle('twin:overview', (_, mode?: 'cached') => rpc('overview', mode));
ipcMain.handle('twin:repoRoutes', () => rpc('repoRoutes'));
ipcMain.handle('twin:definitions', () => rpc('definitions'));
ipcMain.handle(
  'twin:saveDefinitions',
  (_e, definitions: Definitions, version: string | undefined) =>
    rpc('saveDefinitions', definitions, version),
);
ipcMain.handle('twin:saveConfig', (_e, config: TwinConfig) =>
  rpc('saveConfig', config),
);
// 優先度が未設定のチケットを分身が付けるために、認証情報を付ける（4.8）
// 認証情報を読めなくても一覧は返す（補完だけ、しない）
ipcMain.handle('twin:listTickets', async () =>
  rpc(
    'listTickets',
    await credentialsForCore().catch((error: unknown) => {
      console.error('listTickets: could not read credentials', error);
      return undefined;
    }),
  ),
);
ipcMain.handle('twin:getTicket', (_e, id: string, requestId?: string) =>
  rpc('getTicket', String(id), requestId),
);
ipcMain.handle('twin:runLog', (_e, id: string) => rpc('runLog', String(id)));
ipcMain.handle('twin:ticketDiff', (_e, id: string) =>
  rpc('ticketDiff', String(id)),
);
// 質問と履歴の検証は core（境界）。ここでは認証情報を付けるだけ
ipcMain.handle(
  'twin:askTwin',
  async (_e, question: string, history: unknown, id: string) =>
    rpc('askTwin', question, history as never, await credentialsForCore(), id),
);
// 型と大きさの検証は core（境界）。ここでは認証情報を付けるだけ。cancelTypedReply はモデルを呼ばないので付けない
ipcMain.handle(
  'twin:interpretReply',
  async (
    _e,
    id: string,
    consultationId: number,
    text: string,
    direction?: boolean,
  ) =>
    rpc(
      'interpretReply',
      id,
      consultationId,
      text,
      await credentialsForCore(),
      direction,
    ),
);
ipcMain.handle(
  'twin:sendTypedReply',
  async (_e, id: string, interpretationId: string) =>
    rpc('sendTypedReply', id, interpretationId, await credentialsForCore()),
);
ipcMain.handle(
  'twin:cancelTypedReply',
  (_e, id: string, interpretationId: string) =>
    rpc('cancelTypedReply', id, interpretationId),
);
ipcMain.handle('twin:chatHistory', () => rpc('chatHistory'));
ipcMain.handle('twin:applyRouteProposal', (_e, id: string) =>
  rpc('applyRouteProposal', String(id)),
);
ipcMain.handle('twin:cancelRouteProposal', (_e, id: string) =>
  rpc('cancelRouteProposal', String(id)),
);
ipcMain.handle(
  'twin:createTicket',
  (_e, repo: string, title: string, body: string) =>
    rpc('createTicket', String(repo), String(title), String(body ?? '')),
);
ipcMain.handle('twin:adoptTicket', (_e, id: string) =>
  rpc('adoptTicket', String(id)),
);
ipcMain.handle('twin:closeTicket', (_e, id: string, reason: string) =>
  rpc('closeTicket', String(id), reason as CloseReason),
);
ipcMain.handle('twin:releaseTicket', (_e, id: string) =>
  rpc('releaseTicket', String(id)),
);
ipcMain.handle('twin:setTicketKind', (_e, id: string, kind: string) =>
  rpc('setTicketKind', String(id), kind as TicketKind),
);
ipcMain.handle(
  'twin:setTicketPriority',
  (_e, id: string, key: 'urgent' | 'important', on: boolean) =>
    rpc('setTicketPriority', String(id), key, on),
);
// 認証情報は main で付ける（renderer には渡さない）
ipcMain.handle('twin:runTicket', async (_e, id: string) =>
  rpc('runTicket', String(id), await credentialsForCore()),
);
ipcMain.handle(
  'twin:answerTicket',
  async (
    _e,
    id: string,
    text: string,
    consultationId?: number,
    permitOption?: number,
  ) =>
    rpc(
      'answerTicket',
      String(id),
      String(text ?? ''),
      await credentialsForCore(),
      typeof consultationId === 'number' ? consultationId : undefined,
      typeof permitOption === 'number' ? permitOption : undefined,
    ),
);
// チケットの id だけを渡す。状態・ブランチ・PR は core が GitHub から確かめる
ipcMain.handle('twin:openPullRequestAndContinue', async (_e, id: string) =>
  rpc('openPullRequestAndContinue', String(id), await credentialsForCore()),
);
ipcMain.handle('twin:stopRun', (_e, id: string) => rpc('stopRun', String(id)));
ipcMain.handle('twin:runState', () => rpc('runState'));
ipcMain.handle('twin:listMcp', () => rpc('listMcp'));
ipcMain.handle('twin:speak', (_e, text: string) => rpc('speak', String(text)));
ipcMain.handle('twin:transcribe', (_e, samples: unknown) =>
  rpc('transcribe', checkSamples(samples)),
);
ipcMain.handle('twin:addMcp', (_e, request: McpAddRequest) =>
  rpc('addMcp', request),
);
ipcMain.handle('twin:removeMcp', (_e, name: string) =>
  rpc('removeMcp', String(name)),
);
ipcMain.handle('twin:loginMcp', (_e, name: string) =>
  sendToCore({ type: 'loginStart', mcp: String(name) }),
);
ipcMain.handle('twin:openGitHub', async (_e, url: string) => {
  const u = new URL(String(url));
  if (u.protocol !== 'https:' || u.hostname !== 'github.com')
    throw new Error('GitHub 以外の URL は開けません');
  await shell.openExternal(u.toString());
});
ipcMain.handle('twin:openLoginUrl', async (_event, url: string) => {
  if (!isLoginUrl(url)) throw new Error('ログイン以外の URL は開けません');
  await shell.openExternal(url);
});

function waitForLoad(contents: Electron.WebContents): Promise<void> {
  if (!contents.isLoading()) return Promise.resolve();
  return new Promise((resolve) =>
    contents.once('did-finish-load', () => resolve()),
  );
}

/** 確認をすべて実行して結果を出力し、終了する（コンテナや CI での確認用） */
async function spikeReport(): Promise<void> {
  if (!mainWindow) return;
  await waitForLoad(mainWindow.webContents);
  const only = process.env.TWIN_SPIKE_ONLY?.split(',') as CheckId[] | undefined;
  const shot = process.env.TWIN_SPIKE_SCREENSHOT;
  // プレビューは確認のあとに閉じられるので、その前に撮る
  const results = await runChecks(only, async (preview) => {
    if (!shot) return;
    await new Promise((r) => setTimeout(r, 800));
    // 窓を出していないと撮れない。画像のために、確認の結果まで失わない
    try {
      fs.writeFileSync(
        shot.replace(/\.png$/, '-preview.png'),
        (await preview.capturePage()).toPNG(),
      );
    } catch (error) {
      console.error('プレビューの画像を撮れませんでした', error);
    }
  });
  fs.writeFileSync(
    path.join(app.getPath('userData'), 'spike-report.json'),
    JSON.stringify(results, null, 2),
  );
  console.log(`TWIN_SPIKE_REPORT ${JSON.stringify(results)}`);
  if (shot) {
    await new Promise((r) => setTimeout(r, 800));
    fs.writeFileSync(
      shot,
      (await mainWindow.webContents.capturePage()).toPNG(),
    );
  }
  app.exit(results.some((r) => r.status === 'fail') ? 1 : 0);
}

app.whenReady().then(() => {
  // 開発の起動（electron-forge start）は Electron.app のまま動くので、Dock には Electron のアイコンが出る。
  // アプリにしたものは bundle のアイコンを使うので、ここでは触らない。名前（Electron）は bundle の外からは変えられない
  if (!app.isPackaged)
    app.dock?.setIcon(path.join(app.getAppPath(), 'assets', 'icon.png'));
  // 権限は、本体の画面のマイク（声の入力、R-33）だけ許す。プレビューの画面（確認用の別の WebContents）と、ほかの権限は断る
  const fromMainWindow = (wc: Electron.WebContents | null) =>
    !!wc && wc === mainWindow?.webContents;
  session.defaultSession.setPermissionRequestHandler(
    (wc, permission, callback, details) =>
      callback(
        fromMainWindow(wc) &&
          allowRequest(
            permission,
            'mediaTypes' in details ? details.mediaTypes : undefined,
            details.requestingUrl,
            OWN_PAGE_URL,
          ),
      ),
  );
  session.defaultSession.setPermissionCheckHandler(
    (wc, permission, _origin, details) =>
      fromMainWindow(wc) &&
      allowCheck(
        permission,
        'mediaType' in details ? details.mediaType : undefined,
        details.requestingUrl,
        OWN_PAGE_URL,
      ),
  );
  startCore();
  mainWindow = createWindow();
  if (SPIKE_REPORT)
    void spikeReport().catch((error: unknown) => {
      if (quitting) return;
      console.error(error);
      app.exit(1);
    });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  mainWindow = undefined;
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  quitting = true;
  core?.kill();
});
