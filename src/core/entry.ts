// 分身の本体（コア）。Electron の utility プロセスとして動く。
// 画面を持たず、main プロセスとはメッセージだけでやり取りする。
// この入口だけが Electron の utility プロセス（process.parentPort）に依存する。
// checks/ などの中身は Electron に依存させず、将来 CLI からも呼べるようにする。

import type { CoreEvent, CoreRequest } from '../shared/types';
import { runChecks } from './checks';

const port = process.parentPort;

function send(event: CoreEvent): void {
  port.postMessage(event);
}

port.on('message', (messageEvent: { data: CoreRequest }) => {
  const request = messageEvent.data;
  if (request.type === 'runChecks') {
    void runChecks(request, (result) => send({ type: 'checkUpdate', requestId: request.requestId, result }))
      .then((results) => send({ type: 'checksDone', requestId: request.requestId, results }))
      .catch((error: unknown) => {
        send({ type: 'log', level: 'error', message: `checks failed: ${String(error)}` });
        send({ type: 'checksDone', requestId: request.requestId, results: [] });
      });
  }
});

send({ type: 'ready' });
