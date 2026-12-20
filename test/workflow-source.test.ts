import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TwinHome } from '../src/core/home';
import { runTicket } from '../src/core/orchestrator';
import { Tracker } from '../src/core/tracker';
import { Workspaces } from '../src/core/workspace';
import type { RunEvent } from '../src/shared/types';
import {
  BASE_SHA,
  fakeExec,
  fakeGitHub,
  fakeSandboxSpawn,
  fakeWorkspaces,
  scriptedAgent,
} from './helpers';

let home: TwinHome;
let workspace: string;
let sandbox: ReturnType<typeof fakeSandboxSpawn>;
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), `twin-${p}-`));

beforeEach(() => {
  home = new TwinHome(tmp('wfs'));
  home.ensure();
  home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
  workspace = tmp('wfs-ws');
  sandbox = fakeSandboxSpawn();
});

const implementing = () => {
  const g = fakeGitHub();
  g.issue.labels = [
    { name: 'twin' },
    { name: 'twin:kind/docs' },
    { name: 'twin:implementation' },
  ];
  return g;
};
const run = (
  g: ReturnType<typeof fakeGitHub>,
  events: RunEvent[] = [],
  workspaces: Parameters<typeof runTicket>[1]['workspaces'] = fakeWorkspaces(
    () => workspace,
  ),
  exec: Parameters<typeof runTicket>[1]['exec'] = fakeExec().exec,
) =>
  runTicket(
    { repo: 'me/app', number: 1 },
    {
      tracker: new Tracker(g.gh),
      workspaces,
      home,
      auth: { mode: 'subscription' },
      signal: new AbortController().signal,
      emit: (e) => events.push(e),
      agent: scriptedAgent([() => ({ ok: false, error: 'stop' })]).agent,
      exec,
      sandboxSpawn: sandbox.spawn,
    },
  );

describe('C-2: WORKFLOW.md は GitHub のベースブランチから読む', () => {
  it('Tracker.getFile は base64 を読み、404 だけを「無い」と読む', async () => {
    const g = fakeGitHub();
    g.files.set('WORKFLOW.md', 'あ---\n');
    const t = new Tracker(g.gh);
    expect(await t.getFile('me/app', 'WORKFLOW.md', BASE_SHA)).toBe('あ---\n');
    expect(await t.getFile('me/app', 'NOPE.md', BASE_SHA)).toBeUndefined();
  });

  it('ブランチが無い 404 は「ファイルが無い」と読まずに投げる（ブランチの改名や打ち間違いで、黙って既定の手順に戻さない）', async () => {
    const t = new Tracker(async () => {
      throw new Error(
        'gh api GET x: gh: No commit found for the ref refs/heads/mian (HTTP 404)',
      );
    });
    await expect(
      t.getFileWithSha('me/app', 'WORKFLOW.md', 'refs/heads/mian'),
    ).rejects.toThrow('No commit found');
  });

  it('404 以外の失敗は投げる（読めなかったのに「無い」とすると、設定が黙って既定に戻る）', async () => {
    const t = new Tracker(async () => {
      throw new Error('gh api GET x: HTTP 502 Bad Gateway');
    });
    await expect(t.getFile('me/app', 'WORKFLOW.md', BASE_SHA)).rejects.toThrow(
      '502',
    );
  });

  it('GitHub のベースの先頭の hooks を動かす。作業用のコピーの WORKFLOW.md は使わない', async () => {
    const flag = path.join(workspace, 'ran');
    fs.writeFileSync(
      path.join(workspace, 'WORKFLOW.md'),
      '---\nhooks:\n  before_run: "touch /nonexistent/planted"\n---\n',
    );
    const g = implementing();
    g.setWorkflow(`---\nhooks:\n  before_run: "touch ${flag}"\n---\n`);
    await run(g);
    expect(fs.existsSync(flag)).toBe(true);
    expect(g.contentRefs).toEqual([BASE_SHA]);
  });

  it('before_run はサンドボックスの中で、資格情報を外した環境で動かす。ベースと同じ内容の最初の after_create は外で動かす', async () => {
    const created = path.join(tmp('flag'), 'created');
    vi.stubEnv('GH_TOKEN', 'owner-token');
    const g = implementing();
    g.setWorkflow(
      `---\nhooks:\n  after_create: "touch ${created}"\n  before_run: "true"\n---\n`,
    );
    await run(g);
    vi.unstubAllEnvs();
    expect(fs.existsSync(created)).toBe(true);
    expect(sandbox.calls).toHaveLength(1);
    const call = sandbox.calls[0]!;
    expect(call.file).toBe('/usr/bin/sandbox-exec');
    expect(call.args.slice(2)).toEqual(['/bin/sh', '-c', 'true']);
    expect(call.cwd).toBe(fs.realpathSync(workspace));
    expect(call.env.GH_TOKEN).toBeUndefined();
    expect(call.env.GIT_CONFIG_COUNT).toBe('5');
  });

  it('ブランチが既にあって、ベースより先のコミットがあるときは、最初の after_create もサンドボックスで動かす', async () => {
    const g = implementing();
    g.setWorkflow('---\nhooks:\n  after_create: "echo install"\n---\n');
    const ex = fakeExec({ ahead: 2 });
    await run(
      g,
      [],
      fakeWorkspaces(() => workspace),
      ex.exec,
    );
    expect(ex.calls).toContain('git rev-list --count origin/main..HEAD');
    expect(sandbox.calls.map((c) => c.args.slice(2))).toEqual([
      ['/bin/sh', '-c', 'echo install'],
    ]);
  });

  it('ベースより先のコミットを数えられないときも、サンドボックスで動かす（外では動かさない）', async () => {
    const g = implementing();
    g.setWorkflow('---\nhooks:\n  after_create: "echo install"\n---\n');
    const base = fakeExec().exec;
    const exec: typeof base = async (cmd, args, o) => {
      if (args.includes('rev-list')) throw new Error('bad revision');
      return base(cmd, args, o);
    };
    await run(
      g,
      [],
      fakeWorkspaces(() => workspace),
      exec,
    );
    expect(sandbox.calls).toHaveLength(1);
  });

  it('サンドボックスを起動できないときは、エージェントを動かす前に実行を失敗にする', async () => {
    const g = implementing();
    g.setWorkflow('---\nhooks:\n  before_run: "true"\n---\n');
    sandbox.spawn = async () => {
      throw new Error('spawn /usr/bin/sandbox-exec ENOENT');
    };
    const events: RunEvent[] = [];
    expect(await run(g, events)).toBe('failed');
    const text = events.map((e) => e.text).join('\n');
    expect(text).toContain('サンドボックス');
    expect(text).not.toContain('stop');
  });

  it('before_run のコマンド自体が失敗したときは、記録して先へ進む', async () => {
    const g = implementing();
    g.setWorkflow('---\nhooks:\n  before_run: "exit 3"\n---\n');
    sandbox.spawn = async (_f, a) => {
      if (a[2] === '/usr/bin/true') return '';
      throw new Error('exit 3');
    };
    const events: RunEvent[] = [];
    await run(g, events);
    const text = events.map((e) => e.text).join('\n');
    expect(text).toContain('before_run: Error: exit 3');
    expect(text).toContain('stop');
  });

  it('フックの中の git には、危ない設定の無効化だけが環境で渡る（行き先は渡さない）', async () => {
    const out = path.join(workspace, 'env.txt');
    const g = implementing();
    g.setWorkflow(
      `---\nhooks:\n  before_run: 'env | grep ^GIT_ | sort > ${out}'\n---\n`,
    );
    await run(g);
    const env = Object.fromEntries(
      fs
        .readFileSync(out, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
    );
    expect(env.GIT_DIR).toBeUndefined();
    expect(env.GIT_WORK_TREE).toBeUndefined();
    expect(env.GIT_COMMON_DIR).toBeUndefined();
    expect(env.GIT_CONFIG_COUNT).toBe('5');
    expect(env.GIT_CONFIG_KEY_0).toBe('core.fsmonitor');
    expect(env.GIT_CONFIG_VALUE_0).toBe('false');
  });

  it('WORKFLOW.md の読み込みに失敗したら、既定で進まず、実行を失敗にする', async () => {
    const g = implementing();
    const gh = g.gh;
    const failing = {
      ...g,
      gh: async (m: never, p: string, b?: unknown) => {
        if (p.includes('/contents/')) throw new Error('HTTP 502');
        return gh(m, p, b);
      },
    };
    await expect(run(failing as typeof g)).rejects.toThrow('502');
  });

  it('作業用のコピーの .git が想定外の場所を指していたら、何も動かさず、理由を残して失敗にする', async () => {
    const g = implementing();
    const events: RunEvent[] = [];
    const evil = tmp('evil');
    const workspaces = {
      ensure: async () => workspace,
      gitTrust: async (_r: string, ws: string, _b: string) => {
        fs.writeFileSync(path.join(ws, '.git'), `gitdir: ${evil}\n`);
        return {
          workspace: ws,
          root: '/root/app',
          commonDir: '/root/app/.git',
          gitDir: '/root/app/.git/worktrees/ws',
        };
      },
    } as unknown as Workspaces;
    expect(await run(g, events, workspaces)).toBe('failed');
    expect(events.map((e) => e.text).join('\n')).toContain(
      '作業用のコピーの .git',
    );
  });

  it('ベースブランチの fetch に失敗したら、黙らずに記録する', async () => {
    const root = tmp('root');
    const calls: string[] = [];
    const ws = new Workspaces(async (cmd, args) => {
      calls.push(`${cmd} ${args.join(' ')}`);
      if (cmd === 'ghq') return `${root}\n`;
      if (cmd === 'git') throw new Error('fatal: could not read from remote');
      return `${root}\n`; // hop
    });
    const logged: string[] = [];
    await ws.ensure('me/app', 'twin/app-1', 'main', (t) => logged.push(t));
    expect(logged.join('\n')).toContain('fetch できませんでした');
  });
});
