// 分身の本体（コア）。Electron の utility プロセスとして動く。
// 画面を持たず、main プロセスとはメッセージだけでやり取りする。
// この入口だけが Electron の utility プロセス（process.parentPort）に依存する。
// checks/ などの中身は Electron に依存させず、将来 CLI からも呼べるようにする。

import type { CoreEvent, CoreRequest } from '../shared/types';
import { runChecks } from './checks';
import { getLoginStatus, logout, startLogin, type LoginSession } from './claude-auth';
import { buildAgentEnv } from './env';

const port = process.parentPort;

function send(event: CoreEvent): void {
  port.postMessage(event);
}

/** ログインと状態の確認には、Agent SDK と同じ環境（API キーなどを外したもの）を使う */
const loginEnv = () => buildAgentEnv({ mode: 'subscription' });

let login: LoginSession | undefined;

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
