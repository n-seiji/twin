import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TwinHome } from '../../src/core/home';
import { runTicket } from '../../src/core/orchestrator';
import { stageComment } from '../../src/core/prompts';
import { readSpec } from '../../src/core/spec';
import { Tracker } from '../../src/core/tracker';
import { Workspaces } from '../../src/core/workspace';
import { advance, fakeGitHub } from '../helpers';

/**
 * 本物の Agent SDK で、仕様の段階のリードを 1 回だけ動かし、受け入れ基準とタスクを返せることを確かめる
 * （GitHub は偽物、ワークスペースは一時リポジトリ）。仕様のコメントが付いた時点で止める。
 * 費用がかかるので TWIN_LIVE=1 のときだけ動く: TWIN_LIVE=1 pnpm vitest run test/live
 */
describe.skipIf(!process.env.TWIN_LIVE)('本物のエージェント: 仕様', () => {
  it(
    '③ で選んだ解から、受け入れ基準とタスクを書き、仕様のコメントが付く',
    async () => {
      const root = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'twin-live-spec-root-')),
      );
      fs.writeFileSync(
        path.join(root, 'README.md'),
        '# memo-cli\n\nメモを追加・一覧するだけの CLI。`memo add <text>` と `memo list`。データは ~/.memo.json。\n',
      );
      const git = (cwd: string, ...args: string[]) =>
        execFileSync('git', args, { cwd });
      git(root, 'init', '-q', '-b', 'main');
      git(
        root,
        '-c',
        'user.email=t@e',
        '-c',
        'user.name=t',
        'commit',
        '-qam',
        'init',
        '--allow-empty',
      );
      const remote = fs.mkdtempSync(
        path.join(os.tmpdir(), 'twin-live-spec-remote-'),
      );
      git(remote, 'init', '-q', '--bare', '-b', 'main');
      git(root, 'remote', 'add', 'origin', remote);
      git(root, 'push', '-q', '-u', 'origin', 'main');
      const workspace = path.join(
        root,
        '..',
        `twin-live-spec-ws-${Date.now()}`,
      );
      git(root, 'worktree', 'add', '-q', '-b', 'twin/app-1', workspace);

      const home = new TwinHome(
        fs.mkdtempSync(path.join(os.tmpdir(), 'twin-live-spec-home-')),
      );
      home.ensure();
      home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
      const g = fakeGitHub();
      g.issue.title = 'メモを探すのが大変';
      g.issue.body = 'メモが増えてきて、前に書いたメモを見つけるのが大変。';
      g.issue.labels = [
        { name: 'twin' },
        { name: 'twin:kind/feature' },
        { name: 'twin:spec' },
      ];
      g.reply(
        stageComment(
          'selection',
          advance(
            '`memo search <キーワード>` を足す。メモの本文にキーワードを含むものだけを、1 行ずつ表示する。見つからなければ「見つかりません」と出す。案 A（メモにタグを付ける）は手間が大きいので見送った。',
          ),
          'r1',
        ),
      );

      const abort = new AbortController();
      await runTicket(
        { repo: 'me/app', number: 1 },
        {
          tracker: new Tracker(g.gh),
          workspaces: Object.assign(new Workspaces(async () => `${root}\n`), {
            ensure: async () => workspace,
          }),
          home,
          auth: { mode: 'subscription' },
          signal: abort.signal,
          emit: (e) => {
            console.log(`[${e.kind}] ${e.text.slice(0, 160)}`);
            if (g.comments.some((c) => c.body.includes('stage=spec')))
              abort.abort();
          },
        },
      );
      const spec = g.comments.find((c) => c.body.includes('stage=spec'));
      expect(spec).toBeDefined();
      const read = readSpec(spec!.body);
      console.log(spec!.body);
      expect(read?.acceptance_criteria.length).toBeGreaterThan(0);
      expect(read?.acceptance_criteria.length).toBeLessThanOrEqual(10);
      expect(read?.tasks.length).toBeGreaterThan(0);
    },
    10 * 60_000,
  );
});
