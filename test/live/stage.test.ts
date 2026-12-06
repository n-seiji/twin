import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TwinHome } from '../../src/core/home';
import { runTicket } from '../../src/core/orchestrator';
import { Tracker } from '../../src/core/tracker';
import type { Workspaces } from '../../src/core/workspace';
import type { RunEvent } from '../../src/shared/types';
import { fakeGitHub } from '../helpers';

/**
 * 本物の Agent SDK で ① 課題の深掘りを 1 回だけ動かす（GitHub は偽物、ワークスペースは一時リポジトリ）。
 * 費用がかかるので TWIN_LIVE=1 のときだけ動く: TWIN_LIVE=1 pnpm vitest run test/live
 */
describe.skipIf(!process.env.TWIN_LIVE)('本物のエージェント', () => {
  it(
    '① を進めて、成果を Issue（偽物）に書き、② に進む',
    async () => {
      const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-live-'));
      fs.writeFileSync(
        path.join(workspace, 'README.md'),
        '# memo-cli\n\nメモを追加・一覧するだけの CLI。`memo add <text>` と `memo list`。データは ~/.memo.json。\n',
      );
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: workspace });
      execFileSync(
        'git',
        [
          '-c',
          'user.email=t@e',
          '-c',
          'user.name=t',
          'commit',
          '-qam',
          'init',
          '--allow-empty',
        ],
        { cwd: workspace },
      );
      execFileSync('git', ['add', '.'], { cwd: workspace });

      const home = new TwinHome(
        fs.mkdtempSync(path.join(os.tmpdir(), 'twin-live-home-')),
      );
      home.ensure();
      home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
      const g = fakeGitHub();
      g.issue.title = 'メモを探すのが大変';
      g.issue.body = 'メモが増えてきて、前に書いたメモを見つけるのが大変。';

      const abort = new AbortController();
      const events: RunEvent[] = [];
      const status = await runTicket(
        { repo: 'me/app', number: 1 },
        {
          tracker: new Tracker(g.gh),
          workspaces: {
            ensure: async () => workspace,
          } as unknown as Workspaces,
          home,
          auth: { mode: 'subscription' },
          signal: abort.signal,
          emit: (e) => {
            events.push(e);
            console.log(`[${e.kind}] ${e.text.slice(0, 160)}`);
            if (e.kind === 'stage' && e.text.includes('solutions に進みました'))
              abort.abort();
          },
        },
      );
      console.log(
        'status',
        status,
        'cost',
        home.readJsonl<{ costUsd: number }>('runs.jsonl'),
      );
      fs.writeFileSync(
        path.join(os.tmpdir(), 'twin-live-comments.md'),
        g.comments.map((c) => c.body).join('\n\n----\n\n'),
      );
      expect(g.comments[0]?.body).toContain('twin:stage stage=problem');
      expect(g.issue.labels.map((l) => l.name)).toContain('twin:solutions');
    },
    15 * 60_000,
  );
});
