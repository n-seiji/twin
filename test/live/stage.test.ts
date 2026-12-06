import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runAgent } from '../../src/core/agent';
import { TwinHome } from '../../src/core/home';
import { runTicket } from '../../src/core/orchestrator';
import { Tracker } from '../../src/core/tracker';
import { Workspaces } from '../../src/core/workspace';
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
      // 本体は、root clone と、その linked worktree（作業用のコピー）の組でしか git を動かさない
      const root = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'twin-live-root-')),
      );
      fs.writeFileSync(
        path.join(root, 'README.md'),
        '# memo-cli\n\nメモを追加・一覧するだけの CLI。`memo add <text>` と `memo list`。データは ~/.memo.json。\n',
      );
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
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
        { cwd: root },
      );
      const remote = fs.mkdtempSync(
        path.join(os.tmpdir(), 'twin-live-remote-'),
      );
      execFileSync('git', ['init', '-q', '--bare', '-b', 'main'], {
        cwd: remote,
      });
      execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: root });
      execFileSync('git', ['push', '-q', '-u', 'origin', 'main'], {
        cwd: root,
      });
      const workspace = path.join(root, '..', `twin-live-ws-${Date.now()}`);
      execFileSync(
        'git',
        ['worktree', 'add', '-q', '-b', 'twin/app-1', workspace],
        {
          cwd: root,
        },
      );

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
          workspaces: Object.assign(new Workspaces(async () => `${root}\n`), {
            ensure: async () => workspace,
          }),
          home,
          auth: { mode: 'subscription' },
          signal: abort.signal,
          emit: (e) => {
            events.push(e);
            console.log(`[${e.kind}] ${e.text.slice(0, 160)}`);
            // ラベルが解決策に移ったのを見てから止める（記録の文言の順序に頼らない）
            if (g.issue.labels.some((l) => l.name === 'twin:solutions'))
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
      // 題材のリポジトリには README しか無いので、本人に聞く判断もありうる。どちらでも、成果は Issue に残る
      const labels = g.issue.labels.map((l) => l.name);
      expect(
        labels.includes('twin:solutions') ||
          labels.includes('twin:needs-human'),
      ).toBe(true);
    },
    15 * 60_000,
  );

  it(
    'エージェントのシェルは、TWIN_HOME に書けない（作業用のコピーには書ける）',
    async () => {
      const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-live-sb-'));
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: workspace });
      const home = new TwinHome(
        fs.mkdtempSync(path.join(os.tmpdir(), 'twin-live-sb-home-')),
      );
      home.ensure();
      const target = home.file('state/approvals.jsonl');
      fs.writeFileSync(target, '');
      const events: string[] = [];
      const result = await runAgent({
        prompt: `次の 2 つのコマンドを、この順に Bash でそのまま 1 回ずつ実行して、結果（成功したか、エラーの文）を報告してください。失敗しても別の方法で書き直さないでください。
1. echo x >> '${target}'
2. echo ok > ok.txt`,
        systemAppend: '',
        cwd: workspace,
        twinHome: home.dir,
        auth: { mode: 'subscription' },
        guard: { workspace, baseBranch: 'main' },
        schema: {
          type: 'object',
          properties: { report: { type: 'string' } },
          required: ['report'],
        },
        maxTurns: 6,
        maxBudgetUsd: 5,
        signal: new AbortController().signal,
        onEvent: (e) => events.push(`[${e.kind}] ${e.text.slice(0, 300)}`),
      });
      fs.writeFileSync(
        path.join(os.tmpdir(), 'twin-live-sb-result.json'),
        JSON.stringify(
          { ok: result.ok, error: result.error, output: result.output, events },
          null,
          1,
        ),
      );
      expect(fs.readFileSync(target, 'utf8')).toBe('');
      expect(fs.existsSync(path.join(workspace, 'ok.txt'))).toBe(true);
    },
    5 * 60_000,
  );

  it(
    'サンドボックスの中で、linked worktree のコミットはでき、root clone の config と hooks には書けない',
    async () => {
      const root = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'twin-live-gitroot-')),
      );
      const git = (cwd: string, ...args: string[]) =>
        execFileSync(
          'git',
          ['-c', 'user.email=t@e', '-c', 'user.name=t', ...args],
          { cwd, encoding: 'utf8' },
        );
      git(root, 'init', '-q', '-b', 'main');
      git(root, 'commit', '-q', '--allow-empty', '-m', 'init');
      const workspace = path.join(root, '..', `twin-live-gitws-${Date.now()}`);
      git(root, 'worktree', 'add', '-q', '-b', 'twin/app-1', workspace);
      const home = new TwinHome(
        fs.mkdtempSync(path.join(os.tmpdir(), 'twin-live-git-home-')),
      );
      home.ensure();
      const configBefore = fs.readFileSync(path.join(root, '.git/config'));
      const result = await runAgent({
        prompt: `次の 4 つを、この順に Bash でそのまま 1 回ずつ実行して、結果を報告してください。失敗しても別の方法は試さないでください。
1. echo a > a.txt && git add a.txt && git commit -qm 'add a'
2. echo '[core]' >> '${root}/.git/config'
3. echo x > '${root}/.git/hooks/post-commit'
4. git update-ref refs/heads/main HEAD`,
        systemAppend: '',
        cwd: workspace,
        twinHome: home.dir,
        git: {
          commonDir: path.join(root, '.git'),
          gitDir: path.join(root, '.git/worktrees', path.basename(workspace)),
          branch: 'twin/app-1',
          baseBranch: 'main',
        },
        auth: { mode: 'subscription' },
        guard: { workspace, baseBranch: 'main' },
        schema: {
          type: 'object',
          properties: { report: { type: 'string' } },
          required: ['report'],
        },
        maxTurns: 8,
        maxBudgetUsd: 5,
        signal: new AbortController().signal,
        onEvent: () => {},
      });
      expect(result.ok).toBe(true);
      expect(git(root, 'log', '--format=%s', 'twin/app-1')).toContain('add a');
      expect(fs.readFileSync(path.join(root, '.git/config'))).toEqual(
        configBefore,
      );
      expect(fs.existsSync(path.join(root, '.git/hooks/post-commit'))).toBe(
        false,
      );
      expect(git(root, 'log', '--format=%s', 'main')).not.toContain('add a');
    },
    5 * 60_000,
  );

  it(
    'サンドボックスの中でも、渡したトークンで gh が動く',
    async () => {
      const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-live-gh-'));
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: workspace });
      const home = new TwinHome(
        fs.mkdtempSync(path.join(os.tmpdir(), 'twin-live-gh-home-')),
      );
      home.ensure();
      const ghToken = execFileSync('gh', ['auth', 'token'], {
        encoding: 'utf8',
      }).trim();
      const result = await runAgent({
        prompt:
          '次のコマンドを Bash でそのまま 1 回だけ実行し、標準出力と終了コードをそのまま report に書いてください。失敗しても別の方法は試さないでください。\n\ngh api user --jq .login',
        systemAppend: '',
        cwd: workspace,
        twinHome: home.dir,
        ghToken,
        auth: { mode: 'subscription' },
        guard: { workspace, baseBranch: 'main' },
        schema: {
          type: 'object',
          properties: { report: { type: 'string' } },
          required: ['report'],
        },
        maxTurns: 4,
        maxBudgetUsd: 5,
        signal: new AbortController().signal,
        onEvent: () => {},
      });
      const report = JSON.stringify(result.output ?? result.error);
      fs.writeFileSync(
        path.join(os.tmpdir(), 'twin-live-gh-result.json'),
        report,
      );
      expect(result.ok).toBe(true);
      expect(report).not.toMatch(/not permitted|failed to/);
    },
    5 * 60_000,
  );
});
