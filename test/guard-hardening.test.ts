import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decide, type GuardContext } from '../src/core/guard';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), `twin-${p}-`));

describe('C-1: ファイルの道具は、シンボリックリンクと、実行を変えるファイルを通さない', () => {
  const ws = tmp('gw');
  const outside = tmp('gw-out');
  fs.mkdirSync(path.join(ws, 'src'));
  fs.symlinkSync(outside, path.join(ws, 'link'));
  fs.symlinkSync(path.join(outside, 'nope'), path.join(ws, 'dangling'));
  fs.writeFileSync(path.join(ws, '.git'), 'gitdir: x\n');
  fs.symlinkSync(path.join(ws, '.git'), path.join(ws, 'viagit'));
  const ctx: GuardContext = { workspace: ws, baseBranch: 'main' };
  const write = (file: string, tool = 'Write') =>
    decide(
      tool,
      tool === 'NotebookEdit' ? { notebook_path: file } : { file_path: file },
      ctx,
    );

  it('作業用のコピーの中の普通のファイルは書ける（一時ディレクトリが /var のようなリンクの先でも）', () => {
    expect(write(path.join(ws, 'src/a.ts')).behavior).toBe('allow');
    expect(write('src/new/dir/a.ts').behavior).toBe('allow');
  });

  it.each([
    ['外を指すリンクの先', 'link/x.txt'],
    ['外を指すリンクそのもの', 'link'],
    ['先の無いリンク（書くと外にファイルができる）', 'dangling'],
    ['リンクの先にまだ無い階層', 'link/new/dir/x.txt'],
  ])('%s には書けない', (_n, file) => {
    expect(write(file).behavior).toBe('deny');
    expect(write(file, 'Edit').behavior).toBe('deny');
    expect(write(file, 'NotebookEdit').behavior).toBe('deny');
  });

  it.each([
    '.git',
    '.git/config',
    '.git/hooks/pre-commit',
    'sub/.git/config',
    '.GIT/config',
    '.gitmodules',
    'sub/dir/.gitmodules',
    '.claude/settings.json',
    '.claude/skills/x/SKILL.md',
    'pkg/.claude/settings.local.json',
    '.mcp.json',
    'pkg/.MCP.json',
    'viagit/config',
  ])('分身や Claude Code の実行を変えるので、書かせない: %s', (file) => {
    const d = write(file);
    expect(d.behavior).toBe('deny');
    expect(JSON.stringify(d)).toMatch(/実行/);
  });

  it('似た名前は止めない（.github、.gitignore、.claudeignore）', () => {
    for (const f of ['.github/ci.yml', '.gitignore', '.claudeignore'])
      expect(write(f).behavior).toBe('allow');
  });
});

describe('レビュアー（読み取り専用）の git の細かい穴', () => {
  const ws = tmp('ro');
  const link = path.join(tmp('ro-link'), 'ws-link');
  fs.symlinkSync(ws, link);
  const ro: GuardContext = {
    workspace: ws,
    baseBranch: 'main',
    readOnly: true,
  };
  const bash = (command: string) => decide('Bash', { command }, ro).behavior;

  it.each([
    'git log --output=/tmp/x',
    'git log --output /tmp/x',
    'git show --output=x HEAD',
    'git diff --output=f',
    'git diff --ext-diff',
    'git log -p --ext-diff',
    'git fetch --recurse-submodules',
    'git fetch --recurse-submodules=yes origin',
    `git -C ${ws} log --output=/tmp/x`,
  ])('断る: %s', (c) => expect(bash(c)).toBe('deny'));

  it.each([
    `git -C ${ws}/ log --oneline`,
    `git -C ${ws}/ diff origin/main...HEAD`,
    `git -C ${link} diff origin/main...HEAD`,
    'git -C . diff origin/main...HEAD',
    'git -C ./ log -1',
    'git log --oneline origin/main..HEAD',
  ])('通す（作業用のコピーを指す）: %s', (c) => expect(bash(c)).toBe('allow'));

  it.each([
    `git -C ${tmp('other')} log`,
    'git -C .. log',
    `git -C ${ws}/.. log`,
  ])('断る（別の場所）: %s', (c) => expect(bash(c)).toBe('deny'));
});
