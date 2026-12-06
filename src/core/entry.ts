// 分身の本体（コア）。Electron の utility プロセスとして動く。
// 画面を持たず、main プロセスとはメッセージだけでやり取りする。
// この入口だけが Electron の utility プロセス（process.parentPort）に依存する。
// checks/ などの中身は Electron に依存させず、将来 CLI からも呼べるようにする。

import type { CoreEvent, CoreRequest } from '../shared/types';
import { runChecks } from './checks';
import { getLoginStatus, logout, startLogin, type LoginSession } from './claude-auth';
import { buildAgentEnv } from './env';
import { TwinHome } from './home';
import { TwinService } from './service';

const port = process.parentPort;

function send(event: CoreEvent): void {
  port.postMessage(event);
}

/** ログインと状態の確認には、Agent SDK と同じ環境（API キーなどを外したもの）を使う */
const loginEnv = () => buildAgentEnv({ mode: 'subscription' });

let login: LoginSession | undefined;

// TWIN_HOME は main が環境変数で渡す（Mac では ~/Library/Application Support/twin）
const service = new TwinService(new TwinHome(process.env.TWIN_HOME ?? '.twin'), {
  onRunEvent: (event) => send({ type: 'run', event }),
  onRunState: (state) => send({ type: 'runState', state }),
});

function beginLogin(): void {
  login?.cancel();
  let session: LoginSession;
  try {
    session = startLogin(loginEnv(), {
      onUrl: (url) => {
        send({ type: 'log', level: 'info', message: 'login: url ready' });
        send({ type: 'login', event: { type: 'url', url } });
      },
    });
    send({ type: 'log', level: 'info', message: 'login: started' });
  } catch (error) {
    send({ type: 'login', event: { type: 'failed', message: error instanceof Error ? error.message : String(error) } });
    return;
  }
  login = session;
  session.done
    .then(async () => send({ type: 'login', event: { type: 'done', status: await getLoginStatus(loginEnv()) } }))
    .catch((error: unknown) => {
      send({ type: 'log', level: 'info', message: `login: ended (${error instanceof Error ? error.message : String(error)})` });
      if (login === session) {
        send({ type: 'login', event: { type: 'failed', message: error instanceof Error ? error.message : String(error) } });
      }
    })
    .finally(() => {
      if (login === session) login = undefined;
    });
}

port.on('message', (messageEvent: { data: CoreRequest }) => {
  const request = messageEvent.data;
  switch (request.type) {
    case 'runChecks':
      void runChecks(request, (result) => send({ type: 'checkUpdate', requestId: request.requestId, result }))
        .then((results) => send({ type: 'checksDone', requestId: request.requestId, results }))
        .catch((error: unknown) => {
          send({ type: 'log', level: 'error', message: `checks failed: ${String(error)}` });
          send({ type: 'checksDone', requestId: request.requestId, results: [] });
        });
      break;
    case 'rpc': {
      const allowed = ['overview', 'saveConfig', 'listTickets', 'getTicket', 'createTicket', 'adoptTicket', 'runTicket', 'stopRun', 'runState'];
      const fn = !allowed.includes(request.method) ? undefined : (service as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[request.method];
      if (typeof fn !== 'function') {
        send({ type: 'rpcResult', requestId: request.requestId, ok: false, error: `unknown method ${request.method}` });
        break;
      }
      void Promise.resolve()
        .then(() => fn.apply(service, request.params))
        .then(
          (value) => send({ type: 'rpcResult', requestId: request.requestId, ok: true, value }),
          (error: unknown) =>
            send({ type: 'rpcResult', requestId: request.requestId, ok: false, error: error instanceof Error ? error.message : String(error) }),
        );
      break;
    }
    case 'loginStatus':
      void getLoginStatus(loginEnv()).then((status) => send({ type: 'loginStatus', requestId: request.requestId, status }));
      break;
    case 'loginStart':
      beginLogin();
      break;
    case 'loginCode':
      send({ type: 'log', level: 'info', message: `login: code received (active=${Boolean(login)})` });
      login?.submitCode(request.code);
      break;
    case 'loginCancel':
      login?.cancel();
      break;
    case 'logout':
      void logout(loginEnv())
        .catch((error: unknown) => send({ type: 'log', level: 'error', message: `logout failed: ${String(error)}` }))
        .then(() => getLoginStatus(loginEnv()))
        .then((status) => send({ type: 'loginStatus', requestId: request.requestId, status }));
      break;
  }
});

send({ type: 'ready' });
