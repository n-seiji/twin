import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseTicketId } from '../../src/core/domain';
import { TwinHome } from '../../src/core/home';
import { runTicket } from '../../src/core/orchestrator';
import { Tracker, ghCli } from '../../src/core/tracker';
import { Workspaces } from '../../src/core/workspace';

/**
 * 本物の GitHub・ghq・hop・Agent SDK で、Issue 1 件を止まるところまで進める。
 * Issue にコメントとラベルが付き、ブランチと draft PR ができる。捨ててよい Issue で使う。
 *   TWIN_LIVE=1 TWIN_E2E=owner/repo#123 pnpm vitest run test/live/e2e.test.ts
 * TWIN_HOME は一時ディレクトリ（アプリの設定や記録には触れない）。認証はサブスクリプション。
 */
const target = process.env.TWIN_LIVE && process.env.TWIN_E2E;

describe.skipIf(!target)('本物の Issue を進める', () => {
  it(
    '止まるところまで進み、Issue に経緯が残る',
    async () => {
      const ref = parseTicketId(target ?? '');
      if (!ref) throw new Error(`TWIN_E2E の形式が違います: ${target}`);
      const home = new TwinHome(
        fs.mkdtempSync(path.join(os.tmpdir(), 'twin-e2e-home-')),
      );
      home.ensure();
      const config = home.loadConfig();
      home.saveConfig({
        ...config,
        repos: [ref.repo],
        claude: {
          ...config.claude,
          run_budget_usd: Number(process.env.TWIN_E2E_BUDGET ?? 5),
        },
      });
      const tracker = new Tracker(ghCli());

      const status = await runTicket(ref, {
        tracker,
        workspaces: new Workspaces(),
        home,
        auth: { mode: 'subscription' },
        signal: new AbortController().signal,
        emit: (e) => console.log(`[${e.kind}] ${e.text.slice(0, 200)}`),
      });

      console.log(
        'status',
        status,
        'runs',
        JSON.stringify(home.readJsonl('runs.jsonl')),
      );
      const comments = await tracker.getComments(ref);
      expect(comments.some((c) => c.marker?.kind === 'stage')).toBe(true);
      expect(['done', 'escalated', 'budget', 'paused']).toContain(status);
    },
    90 * 60_000,
  );
});
