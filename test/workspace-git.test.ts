import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  execTool,
  gitsFor,
  resolveGitTrust,
  Workspaces,
  type Exec,
} from '../src/core/workspace';

const tmp = (p: string) =>
  fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `twin-${p}-`)));
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=n', ...args], {
    cwd,
    encoding: 'utf8',
  });

/** 本物の git で、root clone と、その worktree を作る */
function repo() {
  const base = tmp('git');
  const root = path.join(base, 'root');
  fs.mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
  git(root, 'add', 'a.txt');
  git(root, 'commit', '-qm', 'init');
  const ws = path.join(base, 'ws');
  git(root, 'worktree', 'add', '-q', '-b', 'twin/app-1', ws);
  return { root, ws };
}

describe('resolveGitTrust（作業用のコピーの .git が、信頼できる場所を指すか）', () => {
  it('root clone と worktree の名前から決めた場所と、.git ファイルが一致すれば通る', () => {
    const { root, ws } = repo();
    const t = resolveGitTrust(root, ws);
    expect(t.gitDir).toBe(path.join(root, '.git/worktrees/ws'));
    expect(t.commonDir).toBe(path.join(root, '.git'));
  });

  it('.git ファイルが別の場所を指していたら、git を動かさず、理由を返す', async () => {
    const { root, ws } = repo();
    const evil = tmp('evil');
    fs.writeFileSync(path.join(ws, '.git'), `gitdir: ${evil}\n`);
    const t = resolveGitTrust(root, ws);
    await expect(gitsFor(execTool, t).ticket(['status'])).rejects.toThrow(
      '作業用のコピーの .git',
    );
  });

  it('.git がディレクトリや別のリポジトリに差し替えられていたら断る', () => {
    const { root, ws } = repo();
    fs.rmSync(path.join(ws, '.git'));
    execFileSync('git', ['init', '-q'], { cwd: ws });
    const t = resolveGitTrust(root, ws);
    expect(() => gitsFor(execTool, t).assertWorkspace()).toThrow('.git');
  });
});

describe('gitsFor（作業用のコピーでの git は、設定を信用せずに動かす）', () => {
  it('作業用のコピーの git は GIT_DIR と GIT_WORK_TREE を明示し、危ない設定を無効にする', async () => {
    const { root, ws } = repo();
    const seen: { args: string[]; env?: Record<string, string> }[] = [];
    const exec: Exec = async (_cmd, args, opts) => {
      seen.push({ args, env: opts.env });
      return '';
    };
    await gitsFor(exec, resolveGitTrust(root, ws)).ticket([
      'status',
      '--porcelain',
    ]);
    const { args, env } = seen[0]!;
    for (const c of [
      'core.fsmonitor=false',
      'core.hooksPath=/dev/null',
      'core.pager=cat',
      'protocol.ext.allow=never',
      'submodule.recurse=false',
    ])
      expect(args).toContain(c);
    expect(args).not.toContain('diff.external=');
    expect(args.slice(-2)).toEqual(['status', '--porcelain']);
    expect(env?.GIT_DIR).toBe(path.join(root, '.git/worktrees/ws'));
    expect(env?.GIT_COMMON_DIR).toBe(path.join(root, '.git'));
    expect(env?.GIT_WORK_TREE).toBe(ws);
    expect(env?.GIT_OPTIONAL_LOCKS).toBe('0');
  });

  it('ネットワークの認証（credential.helper、core.sshCommand）は、空にして壊さない', async () => {
    const { root, ws } = repo();
    const seen: string[][] = [];
    const exec: Exec = async (_c, args) => {
      seen.push(args);
      return '';
    };
    await gitsFor(exec, resolveGitTrust(root, ws)).root(['fetch', 'origin']);
    expect(seen[0]!.join(' ')).not.toMatch(/credential\.helper|sshCommand/);
  });

  it('本物の git: .git を差し替えても、エージェントが置いた設定の fsmonitor は動かない', async () => {
    const { root, ws } = repo();
    // 作業用のコピーの git ディレクトリの設定に fsmonitor を仕込む（エージェントが書き換えた想定）
    const flag = path.join(tmp('flag'), 'ran');
    const hook = path.join(tmp('hook'), 'fsm.sh');
    fs.writeFileSync(hook, `#!/bin/sh\ntouch ${flag}\n`, { mode: 0o755 });
    fs.writeFileSync(
      path.join(root, '.git/config'),
      `${fs.readFileSync(path.join(root, '.git/config'), 'utf8')}[core]\n\tfsmonitor = ${hook}\n`,
    );
    const g = gitsFor(execTool, resolveGitTrust(root, ws));
    const out = await g.ticket([
      'status',
      '--porcelain',
      '--ignore-submodules=all',
    ]);
    expect(out).toBe('');
    expect(fs.existsSync(flag)).toBe(false);
  });

  it('本物の git: 作業用のコピーの HEAD を読め、root では fetch 先を触れる', async () => {
    const { root, ws } = repo();
    const g = gitsFor(execTool, resolveGitTrust(root, ws));
    expect((await g.ticket(['rev-parse', 'HEAD'])).trim()).toMatch(
      /^[0-9a-f]{40}$/,
    );
    expect((await g.root(['rev-parse', 'main'])).trim()).toMatch(
      /^[0-9a-f]{40}$/,
    );
  });
});

describe('フックの git（hookEnv）', () => {
  it('本物の git: 差分を読める（diff.external を空にすると git diff が動かなくなる）', async () => {
    const { root, ws } = repo();
    fs.writeFileSync(path.join(ws, 'a.txt'), 'b\n');
    const g = gitsFor(execTool, resolveGitTrust(root, ws));
    // 手元の diff.external（difftastic など）に依存しないよう --no-ext-diff を付ける
    expect(await g.ticket(['diff', '--no-ext-diff'])).toContain('+b');
  });

  it('GIT_DIR などを渡さない（フックの中の git clone や git -C が動くように）', () => {
    const { root, ws } = repo();
    const env = gitsFor(execTool, resolveGitTrust(root, ws)).hookEnv();
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR'])
      expect(env[k]).toBeUndefined();
  });

  it('本物の git: フックの中で git clone ができ、作業用のコピーの git も動く', () => {
    const { root, ws } = repo();
    const bare = path.join(tmp('bare'), 'r.git');
    git(root, 'clone', '-q', '--bare', root, bare);
    const dest = path.join(tmp('dest'), 'c');
    const env = gitsFor(execTool, resolveGitTrust(root, ws)).hookEnv();
    execFileSync('bash', ['-c', `git clone -q ${bare} ${dest} && git status`], {
      cwd: ws,
      env: { ...process.env, ...env },
    });
    expect(fs.existsSync(path.join(dest, 'a.txt'))).toBe(true);
  });
});

describe('Workspaces.gitTrust', () => {
  it('作業ブランチの参照の置き場を先に作る（packed-refs にまとめられて無くなっていても、サンドボックスの中でコミットできる）', async () => {
    const { root, ws } = repo();
    git(root, 'pack-refs', '--all', '--prune');
    expect(fs.existsSync(path.join(root, '.git/refs/heads/twin'))).toBe(false);
    const w = new Workspaces(async () => `${root}\n`);
    const t = await w.gitTrust('me/app', ws, 'twin/app-1');
    expect(t.gitDir).toBe(path.join(root, '.git/worktrees/ws'));
    expect(fs.existsSync(path.join(root, '.git/refs/heads/twin'))).toBe(true);
    expect(fs.existsSync(path.join(root, '.git/logs/refs/heads/twin'))).toBe(
      true,
    );
  });
});
