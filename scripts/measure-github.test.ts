import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'vitest';
import { TwinHome } from '../src/core/home';
import { TwinService } from '../src/core/service';
import { ghCli, Tracker, type GhApi } from '../src/core/tracker';
import type { Workspaces } from '../src/core/workspace';

/**
 * 開発用の計測。一覧（listTickets）と詳細（getTicket）が、GitHub を何回・何段で読むかを、本物の gh と本物の repo で測る。
 * 読むだけで、実行は始めず、GitHub に何も書かない（TWIN_HOME は一時のフォルダ）。
 * ネットワークと gh のログインが要るので、普段の `pnpm test` では飛ばす:
 *   MEASURE_GITHUB=1 pnpm exec vitest run scripts/measure-github.test.ts
 * 既定の repo は n-seiji/twin。MEASURE_REPO で変える。詳細は一覧の先頭のチケットを読む（MEASURE_TICKET で変える）
 *
 * 段（rounds）は、互いを待つ呼び出しの数。呼び出しは、いまの段の最も早い終わりより後に始まったら、次の段に数える
 */

const run = process.env.MEASURE_GITHUB === '1';
const REPO = process.env.MEASURE_REPO ?? 'n-seiji/twin';

interface Call {
  label: string;
  start: number;
  end: number;
}

/** 本物の gh を包み、呼び出しごとの開始と終了を記録する */
function recorded(): { gh: GhApi; calls: Call[] } {
  const real = ghCli();
  const calls: Call[] = [];
  const gh: GhApi = async (method, p, body) => {
    const start = performance.now();
    try {
      return await real(method, p, body);
    } finally {
      calls.push({ label: `${method} ${p}`, start, end: performance.now() });
    }
  };
  return { gh, calls };
}

function rounds(calls: Call[]): number {
  let count = 0;
  let earliestEnd = -Infinity;
  for (const c of [...calls].sort((a, b) => a.start - b.start)) {
    if (c.start > earliestEnd) {
      count++;
      earliestEnd = c.end;
    } else earliestEnd = Math.min(earliestEnd, c.end);
  }
  return count;
}

function service(gh: GhApi) {
  const home = new TwinHome(
    fs.mkdtempSync(path.join(os.tmpdir(), 'twin-measure-')),
  );
  home.ensure();
  home.saveConfig({ ...home.loadConfig(), repos: [REPO] });
  return new TwinService(
    home,
    { onRunEvent: () => {}, onRunState: () => {} },
    { tracker: new Tracker(gh), workspaces: {} as Workspaces },
  );
}

function report(name: string, calls: Call[], ms: number): void {
  const t0 = Math.min(...calls.map((c) => c.start));
  const lines = [...calls]
    .sort((a, b) => a.start - b.start)
    .map(
      (c) =>
        `    +${Math.round(c.start - t0)}..${Math.round(c.end - t0)}ms  ${c.label}`,
    );
  console.log(
    `[measure] ${name}: rounds=${rounds(calls)} calls=${calls.length} ${Math.round(ms)}ms\n${lines.join('\n')}`,
  );
}

describe.skipIf(!run)('GitHub の読み取りの段数', () => {
  it('listTickets と getTicket（コールド）を測る', async () => {
    const listing = recorded();
    const listService = service(listing.gh);
    let t = performance.now();
    const tickets = await listService.listTickets();
    report('listTickets', listing.calls, performance.now() - t);

    const id = process.env.MEASURE_TICKET ?? tickets[0]?.id;
    if (!id) throw new Error(`${REPO} に twin ラベルのチケットがありません`);
    // 詳細は、一覧を読んでいない（手順も本人の名前も覚えていない）状態から測る
    const detail = recorded();
    t = performance.now();
    const got = await service(detail.gh).getTicket(id);
    report(
      `getTicket ${id}（PR ${got.pullRequests.length} 件）`,
      detail.calls,
      performance.now() - t,
    );
  }, 60_000);
});
