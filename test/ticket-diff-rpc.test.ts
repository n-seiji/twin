import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { TwinHome } from '../src/core/home';
import { TwinService } from '../src/core/service';
import { execTool, Workspaces, type Exec } from '../src/core/workspace';

const tmp = (p: string) =>
  fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `twin-${p}-`)));
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=n', ...args], {
    cwd,
    encoding: 'utf8',
  });

function setup() {
  const base = tmp('rpc');
  const root = path.join(base, 'root');
  fs.mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'init');
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const ws = path.join(base, 'ws');
  git(root, 'worktree', 'add', '-q', '-b', 'twin/app-1', ws);
  fs.writeFileSync(path.join(ws, 'a.txt'), 'a\nb\n');
  fs.writeFileSync(path.join(ws, 'c.txt'), 'c\n');
  git(ws, 'add', '.');
  git(ws, 'commit', '-qm', 'work');
  const exec: Exec = (cmd, args, opts) =>
    cmd === 'ghq' ? Promise.resolve(`${root}\n`) : execTool(cmd, args, opts);
  const home = new TwinHome(tmp('home'));
  home.ensure();
  home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
  const service = new TwinService(
    home,
    { onRunEvent: () => {}, onRunState: () => {} },
    { workspaces: new Workspaces(exec), run: { exec } },
  );
  return { service, home, ws };
}

describe('ticketDiff RPC', () => {
  it('チケットの id から、構造化した差分を返す（グループはまだ無いので、全部「そのほか」）', async () => {
    const { service, ws } = setup();
    const r = await service.ticketDiff('me/app#1');
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    expect(r.diff.files.map((f) => f.path).sort()).toEqual(['a.txt', 'c.txt']);
    expect(r.diff.head).toBe(git(ws, 'rev-parse', 'HEAD').trim());
    // 記録が無くても、画面が扱う形は 1 つ（全部「そのほか」）
    expect(r.diff.groups.map((g) => [g.title, g.files.sort()])).toEqual([
      ['そのほか', ['a.txt', 'c.txt']],
    ]);
  });

  it('いちばん新しいレビューのグループを、差分と突き合わせて返す', async () => {
    const { service, home, ws } = setup();
    const head = git(ws, 'rev-parse', 'HEAD').trim();
    const rec = (groups: unknown) => ({
      ticket: 'me/app#1',
      commentId: 1,
      head,
      groups,
    });
    home.appendJsonl(
      'state/review-groups.jsonl',
      rec([{ title: '古い', summary: 's', files: ['a.txt'] }]),
    );
    home.appendJsonl(
      'state/review-groups.jsonl',
      rec([{ title: '新しい', summary: 's', files: ['c.txt', 'zzz.txt'] }]),
    );
    home.appendJsonl('state/review-groups.jsonl', {
      ...rec([{ title: '別のチケット', summary: 's', files: ['a.txt'] }]),
      ticket: 'me/app#2',
    });
    const r = await service.ticketDiff('me/app#1');
    if (!r.ok) throw new Error('failed');
    expect(r.diff.groups.map((g) => [g.title, g.files])).toEqual([
      ['新しい', ['c.txt']],
      ['そのほか', ['a.txt']],
    ]);
  });

  it('レビューのあとに新しいコミットが入ったら（差し戻しのあと）、前のラウンドのグループは使わない', async () => {
    const { service, home, ws } = setup();
    const reviewed = git(ws, 'rev-parse', 'HEAD').trim();
    home.appendJsonl('state/review-groups.jsonl', {
      ticket: 'me/app#1',
      commentId: 1,
      head: reviewed,
      groups: [{ title: '前のラウンド', summary: 's', files: ['a.txt'] }],
    });
    fs.writeFileSync(path.join(ws, 'd.txt'), 'd\n');
    git(ws, 'add', 'd.txt');
    git(ws, 'commit', '-qm', 'after send-back');
    const r = await service.ticketDiff('me/app#1');
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    expect(r.diff.head).toBe(git(ws, 'rev-parse', 'HEAD').trim());
    expect(r.diff.head).not.toBe(reviewed);
    expect(r.diff.groups.map((g) => [g.title, g.files.sort()])).toEqual([
      ['そのほか', ['a.txt', 'c.txt', 'd.txt']],
    ]);
  });

  it('head の無い古い記録のグループは、どの差分か分からないので使わない', async () => {
    const { service, home } = setup();
    home.appendJsonl('state/review-groups.jsonl', {
      ticket: 'me/app#1',
      commentId: 1,
      groups: [{ title: '古い形式', summary: 's', files: ['a.txt'] }],
    });
    const r = await service.ticketDiff('me/app#1');
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    expect(r.diff.groups.map((g) => g.title)).toEqual(['そのほか']);
  });

  it('null や形の違う行が混ざっていても、ある行だけでグループを返す', async () => {
    const { service, home, ws } = setup();
    const head = git(ws, 'rev-parse', 'HEAD').trim();
    fs.writeFileSync(
      home.file('state/review-groups.jsonl'),
      [
        JSON.stringify({
          ticket: 'me/app#1',
          commentId: 1,
          head,
          groups: [{ title: '有効', summary: 's', files: ['c.txt'] }],
        }),
        'null',
        '"文字列"',
        '[1]',
        '42',
        JSON.stringify({ ticket: 1, groups: 'x' }),
        '',
      ].join('\n'),
    );
    const r = await service.ticketDiff('me/app#1');
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    expect(r.diff.groups.map((g) => g.title)).toEqual(['有効', 'そのほか']);
  });

  it('グループの記録を読めなくても、差分は返す（グループは空の突き合わせ）', async () => {
    const { service, home } = setup();
    vi.spyOn(home, 'readJsonl').mockImplementation(() => {
      throw new Error('EIO');
    });
    const r = await service.ticketDiff('me/app#1');
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    expect(r.diff.files).toHaveLength(2);
  });

  it('設定にないリポジトリと、形の違う id は、境界で断る', async () => {
    const { service } = setup();
    await expect(service.ticketDiff('other/repo#1')).rejects.toThrow('repos');
    await expect(service.ticketDiff('--output=x')).rejects.toThrow('形式');
  });
});
