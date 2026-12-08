import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeTicketDiff } from '../src/core/ticket-diff';
import {
  execTool,
  execToolCapped,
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
const write = (dir: string, name: string, content: string | Buffer) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), content);
};

const BRANCH = 'twin/app-1';

/** ghq の代わりに root clone を答え、ほかは本物を動かす exec */
const execFor =
  (root: string): Exec =>
  (cmd, args, opts) =>
    cmd === 'ghq' ? Promise.resolve(`${root}\n`) : execTool(cmd, args, opts);

/**
 * 本物の git で、root clone（main、origin/main は同じコミット）と、変更の入った worktree を作る。
 * main はあとから進む（作業ブランチに無い変更）ので、三点（merge base からの）差分かを確かめられる
 */
function repo() {
  const base = tmp('diff');
  const root = path.join(base, 'root');
  fs.mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  write(root, 'keep.txt', 'one\ntwo\nthree\n');
  write(root, 'old name.txt', 'rename me\n'.repeat(5));
  write(root, 'gone.txt', 'bye\n');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'init');
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const ws = path.join(base, 'ws');
  git(root, 'worktree', 'add', '-q', '-b', BRANCH, ws);
  write(ws, 'keep.txt', 'one\nTWO\nthree\n');
  write(ws, 'docs/日本語 ファイル.md', '# 見出し\n');
  write(ws, 'bin.dat', Buffer.from([0, 1, 2, 0, 255]));
  git(ws, 'mv', 'old name.txt', 'new name.txt');
  git(ws, 'rm', '-q', 'gone.txt');
  git(ws, 'add', '-A');
  git(ws, 'commit', '-qm', 'work');
  // main が先に進む。作業ブランチの差分には出ないはず
  write(root, 'main-only.txt', 'later\n');
  git(root, 'add', 'main-only.txt');
  git(root, 'commit', '-qm', 'main moves');
  git(root, 'update-ref', 'refs/remotes/origin/main', 'main');
  return { base, root, ws };
}

const run = (
  root: string,
  over: Partial<Parameters<typeof computeTicketDiff>[0]> = {},
) => {
  const exec = execFor(root);
  return computeTicketDiff({
    workspaces: new Workspaces(exec),
    exec,
    repo: 'me/app',
    branch: BRANCH,
    baseBranch: 'main',
    ...over,
  });
};

describe('computeTicketDiff（本物の git で）', () => {
  it('merge base からの作業ブランチの差分を、構造化して返す（ベースが進んだ分は含めない）', async () => {
    const { root, ws } = repo();
    const r = await run(root);
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    const byPath = Object.fromEntries(r.diff.files.map((f) => [f.path, f]));
    expect(Object.keys(byPath).sort()).toEqual(
      [
        'bin.dat',
        'docs/日本語 ファイル.md',
        'gone.txt',
        'keep.txt',
        'new name.txt',
      ].sort(),
    );
    expect(byPath['keep.txt']).toMatchObject({
      status: 'modified',
      added: 1,
      removed: 1,
    });
    expect(byPath['docs/日本語 ファイル.md']).toMatchObject({
      status: 'added',
      added: 1,
    });
    expect(byPath['gone.txt']).toMatchObject({ status: 'deleted', removed: 1 });
    expect(byPath['bin.dat']).toMatchObject({ binary: true, status: 'added' });
    expect(byPath['new name.txt']).toMatchObject({
      status: 'renamed',
      oldPath: 'old name.txt',
    });
    expect(r.diff).toMatchObject({
      base: 'main',
      branch: BRANCH,
      truncated: false,
    });
    expect(r.diff.head).toBe(git(ws, 'rev-parse', 'HEAD').trim());
    // グループの記録が無ければ、全部「そのほか」の 1 グループ（空の配列は返さない）
    expect(r.diff.groups).toEqual([
      expect.objectContaining({
        title: 'そのほか',
        files: expect.arrayContaining(['keep.txt']),
      }),
    ]);
  });

  it('グループは、実際の差分と突き合わせて返す', async () => {
    const { root, ws } = repo();
    const r = await run(root, {
      stored: {
        head: git(ws, 'rev-parse', 'HEAD').trim(),
        groups: [
          { title: '本文', summary: 's', files: ['keep.txt', 'ghost.txt'] },
        ],
      },
    });
    if (!r.ok) throw new Error('failed');
    expect(r.diff.groups[0]).toEqual({
      title: '本文',
      summary: 's',
      files: ['keep.txt'],
    });
    expect(r.diff.groups.at(-1)!.title).toBe('そのほか');
  });

  it('diff.external を設定してあっても、unified diff を返す（旗を渡している）', async () => {
    const { root, base } = repo();
    const script = path.join(base, 'garbage.sh');
    fs.writeFileSync(script, '#!/bin/sh\necho GARBAGE-NOT-A-DIFF\n', {
      mode: 0o755,
    });
    git(root, 'config', 'diff.external', script);
    // 設定が本当に効く環境であることの確認（旗なしの git diff は、外部のプログラムの出力になる）
    expect(git(root, 'diff', 'main', BRANCH)).toContain('GARBAGE-NOT-A-DIFF');
    const r = await run(root);
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    expect(r.diff.files.map((f) => f.path)).toContain('keep.txt');
  });

  it('diff.noprefix の設定があっても、パスを正しく読む', async () => {
    const { root } = repo();
    git(root, 'config', 'diff.noprefix', 'true');
    const r = await run(root);
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    // バイナリや名前の変更のように、見出しの行だけで決まるパスも、接頭辞の設定に左右されない
    expect(r.diff.files.map((f) => f.path).sort()).toEqual(
      [
        'bin.dat',
        'docs/日本語 ファイル.md',
        'gone.txt',
        'keep.txt',
        'new name.txt',
      ].sort(),
    );
  });

  it('作業用のコピーに「* -diff」の .gitattributes があっても（未コミットでもコミット済みでも）、テキストの差分を返す', async () => {
    const { root, ws } = repo();
    write(ws, '.gitattributes', '* -diff\n');
    const uncommitted = await run(root);
    if (!uncommitted.ok) throw new Error(JSON.stringify(uncommitted.error));
    const keep = uncommitted.diff.files.find((f) => f.path === 'keep.txt');
    expect(keep).toMatchObject({ binary: false });
    expect(keep!.hunks.length).toBeGreaterThan(0);

    git(ws, 'add', '.gitattributes');
    git(ws, 'commit', '-qm', 'attrs');
    const committed = await run(root);
    if (!committed.ok) throw new Error(JSON.stringify(committed.error));
    const keep2 = committed.diff.files.find((f) => f.path === 'keep.txt');
    expect(keep2).toMatchObject({ binary: false });
    expect(keep2!.hunks.length).toBeGreaterThan(0);
  });

  it('git が 2.40 より古ければ、旗なしで動かさず、型のあるエラーにする', async () => {
    const { root } = repo();
    const real = execFor(root);
    const calls: string[][] = [];
    const exec: Exec = (cmd, args, opts) => {
      calls.push(args);
      return cmd === 'git' && args[0] === '--version'
        ? Promise.resolve('git version 2.39.5\n')
        : real(cmd, args, opts);
    };
    const r = await run(root, { exec, workspaces: new Workspaces(exec) });
    expect(r).toMatchObject({ ok: false, error: { kind: 'git_too_old' } });
  });

  it('上限を超える大きな差分は、git_failed ではなく、読めた分を truncated つきで返す', async () => {
    const { root, ws } = repo();
    // 18MB（git の出力がこの上限を超える）。行は短くして、行の数の上限ではなく、バイトの上限に当てる
    write(ws, 'big.txt', 'abcdefghi\n'.repeat(1_800_000));
    git(ws, 'add', 'big.txt');
    git(ws, 'commit', '-qm', 'big');
    const r = await run(root);
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    expect(r.diff.truncated).toBe(true);
    const big = r.diff.files.find((f) => f.path === 'big.txt');
    expect(big).toMatchObject({ status: 'added', truncated: true });
  }, 60_000);

  it('ファイルがシンボリックリンクに変わっても（種類の変更）、パスは 1 つにまとめ、「そのほか」にも 1 回だけ出す', async () => {
    const { root, ws } = repo();
    fs.rmSync(path.join(ws, 'keep.txt'));
    fs.symlinkSync('new name.txt', path.join(ws, 'keep.txt'));
    git(ws, 'add', '-A');
    git(ws, 'commit', '-qm', 'type change');
    const r = await run(root, {
      stored: {
        head: git(ws, 'rev-parse', 'HEAD').trim(),
        groups: [{ title: 'x', summary: '', files: ['bin.dat'] }],
      },
    });
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    const paths = r.diff.files.map((f) => f.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths.filter((p) => p === 'keep.txt')).toHaveLength(1);
    const listed = r.diff.groups.flatMap((g) => g.files);
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed.sort()).toEqual([...paths].sort());
  });

  it('worktree が無ければ no_worktree', async () => {
    const { root, ws } = repo();
    git(root, 'worktree', 'remove', '--force', ws);
    const r = await run(root);
    expect(r).toMatchObject({ ok: false, error: { kind: 'no_worktree' } });
  });

  it('変更が無ければ no_changes', async () => {
    const { base, root } = repo();
    const ws2 = path.join(base, 'ws2');
    git(root, 'worktree', 'add', '-q', '-b', 'twin/app-2', ws2, 'main');
    const r = await run(root, { branch: 'twin/app-2' });
    expect(r).toMatchObject({ ok: false, error: { kind: 'no_changes' } });
  });

  it('- で始まる、または空白や .. を含むブランチ名・ベース名は、git を動かさず invalid_ref', async () => {
    const { root } = repo();
    let calls = 0;
    const exec: Exec = (cmd, args, opts) => {
      calls++;
      return execFor(root)(cmd, args, opts);
    };
    for (const bad of [
      '--output=/tmp/x',
      '-x',
      'a b',
      'a..b',
      '',
      'a\nb',
      'x:y',
    ]) {
      const r1 = await run(root, {
        branch: bad,
        exec,
        workspaces: new Workspaces(exec),
      });
      const r2 = await run(root, {
        baseBranch: bad,
        exec,
        workspaces: new Workspaces(exec),
      });
      expect(r1).toMatchObject({ ok: false, error: { kind: 'invalid_ref' } });
      expect(r2).toMatchObject({ ok: false, error: { kind: 'invalid_ref' } });
    }
    expect(calls).toBe(0);
  });

  it('git が失敗したら git_failed（ベースの参照が無い）', async () => {
    const { root } = repo();
    const r = await run(root, { baseBranch: 'no-such-base' });
    expect(r).toMatchObject({ ok: false, error: { kind: 'git_failed' } });
  });

  it('git にはタイムアウトと読み取りの上限を渡す', async () => {
    const { root } = repo();
    const seen: { timeoutMs?: number; maxBytes: number }[] = [];
    await run(root, {
      execCapped: (cmd, args, opts) => {
        seen.push({ timeoutMs: opts.timeoutMs, maxBytes: opts.maxBytes });
        return execToolCapped(cmd, args, opts);
      },
      timeoutMs: 1234,
    });
    expect(seen).toEqual([{ timeoutMs: 1234, maxBytes: 16 * 1024 * 1024 }]);
  });
});
