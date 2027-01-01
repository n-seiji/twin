import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TwinHome } from '../src/core/home';
import { TwinService } from '../src/core/service';
import { Tracker } from '../src/core/tracker';
import type { RunEvent } from '../src/shared/types';
import { fakeExec, fakeGitHub, fakeWorkspaces, scriptedAgent } from './helpers';
import {
  SANDBOX_EXEC,
  buildSandboxProfile,
  buildSandboxedArgv,
  buildSandboxedEnv,
  runSandboxedScript,
  runSandboxedScripts,
  SandboxUnavailableError,
  type SandboxSpawn,
} from '../src/core/sandboxed-command';

const dirs: string[] = [];
const tmp = (p: string) => {
  const d = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), `twin-sbx-${p}-`)),
  );
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0))
    fs.rmSync(d, { recursive: true, force: true });
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('プロファイルと引数', () => {
  const base = {
    cwd: '/work/app',
    scratchDir: '/scratch/s1',
    twinHome: '/home/me/twin',
    credentialPaths: ['/home/me/.ssh', '/home/me/.aws'],
    uid: 501,
  };

  it('書けるのは cwd と scratch だけ。.git は書けず、本人の資格情報と TWIN_HOME は読めない', () => {
    const p = buildSandboxProfile(base);
    const lines = p.split('\n');
    expect(lines.slice(0, 3)).toEqual([
      '(version 1)',
      '(allow default)',
      '(deny file-write*)',
    ]);
    expect(p).toContain('(subpath "/work/app")');
    expect(p).toContain('(subpath "/scratch/s1")');
    expect(p).toContain('(deny file-read* (subpath "/home/me/.ssh"))');
    expect(p).toContain('(deny file-read* (subpath "/home/me/.aws"))');
    expect(p).toContain('(deny file-read* (subpath "/home/me/twin"))');
    expect(p).toContain('(deny network-outbound (remote unix-socket))');
    // pnpm は TMPDIR に関わらず /private/tmp にロックを作る。名前を 4 つに絞り、正規表現は使わない
    for (const d of [
      'pnpm-dir-locks',
      'pnpm-modules-swaps',
      'pnpm-store-operation-locks',
      'pnpm-verify-deps-install-locks',
    ])
      expect(p).toContain(`(subpath "/private/tmp/${d}-501")`);
    expect(p).not.toContain('pnpm-[a-z-]');
    // 最後に当たった規則が効く: .git の拒否は、cwd を許す規則のあとに来る
    expect(p.lastIndexOf('(deny file-write* (subpath "/work/app/.git"))')).toBe(
      p.lastIndexOf('(deny file-write*'),
    );
  });

  it('アプリの起動、Apple Events、設定の書き込み、クリップボード、他プロセスへのシグナル、他の端末への書き込みを拒む', () => {
    const p = buildSandboxProfile(base);
    for (const rule of [
      '(deny lsopen)',
      '(deny appleevent-send)',
      '(deny user-preference-write)',
      '(deny mach-lookup (global-name "com.apple.pasteboard.1"))',
      '(deny file-write* (regex #"^/dev/ttys"))',
    ])
      expect(p).toContain(rule);
    // 端末への書き込みは許さない（/dev/null と /dev/dtracehelper だけ）
    expect(p).not.toContain('(regex #"^/dev/tty")');
    expect(p).toContain('(literal "/dev/null")');
    expect(p).toContain('(literal "/dev/dtracehelper")');
    // 全部断ってから、同じサンドボックスの中だけ許す（順序が意味を持つ）
    expect(p.indexOf('(deny signal)')).toBeGreaterThan(-1);
    expect(p.indexOf('(allow signal (target same-sandbox))')).toBe(
      p.indexOf('(deny signal)') + '(deny signal)\n'.length,
    );
  });

  it('デバッグポートが渡されたときだけ、そのポートへの接続を断る', () => {
    expect(buildSandboxProfile(base)).not.toContain('remote tcp');
    expect(buildSandboxProfile({ ...base, blockedLocalPort: 9333 })).toContain(
      '(deny network-outbound (remote tcp "localhost:9333"))',
    );
  });

  it('cwd が TWIN_HOME の中なら、読み書きを許し直す（許し直しは TWIN_HOME の拒否のあと）', () => {
    const p = buildSandboxProfile({
      ...base,
      cwd: '/home/me/twin/state/verify/v-1',
    });
    const allow =
      '(allow file-read* file-write* (subpath "/home/me/twin/state/verify/v-1"))';
    expect(p.indexOf(allow)).toBeGreaterThan(
      p.indexOf('(deny file-read* (subpath "/home/me/twin"))'),
    );
    // cwd の親は、中身は読めないまま stat だけできる（pnpm --dir や realpath が親を辿る）
    for (const d of [
      '/home/me/twin',
      '/home/me/twin/state',
      '/home/me/twin/state/verify',
    ])
      expect(p).toContain(`(allow file-read-metadata (literal "${d}"))`);
    expect(buildSandboxProfile(base)).not.toContain('(allow file-read');
  });

  it('引用符とバックスラッシュを escape し、改行と NUL を含むパスは断る', () => {
    expect(buildSandboxProfile({ ...base, cwd: '/work/a"b\\c' })).toContain(
      '(subpath "/work/a\\"b\\\\c")',
    );
    expect(() => buildSandboxProfile({ ...base, cwd: '/work/a\nb' })).toThrow();
    expect(() =>
      buildSandboxProfile({ ...base, credentialPaths: ['/x\0y'] }),
    ).toThrow();
  });

  it('引数は sandbox-exec -p <profile> /bin/sh -c <command>', () => {
    expect(buildSandboxedArgv('pnpm test', '(version 1)')).toEqual({
      file: SANDBOX_EXEC,
      args: ['-p', '(version 1)', '/bin/sh', '-c', 'pnpm test'],
    });
    expect(SANDBOX_EXEC).toBe('/usr/bin/sandbox-exec');
  });
});

describe('環境変数', () => {
  it('許可した名前だけを渡し、資格情報らしい名前は許可した名前でも外す。TMPDIR とキャッシュは scratch に向ける', () => {
    const env = buildSandboxedEnv(
      {
        PATH: '/usr/bin',
        HOME: '/home/me',
        USER: 'me',
        LOGNAME: 'me',
        SHELL: '/bin/zsh',
        LANG: 'ja_JP.UTF-8',
        LC_ALL: 'C',
        TERM: 'xterm',
        TZ: 'Asia/Tokyo',
        MISE_DATA_DIR: '/m',
        MISE_GITHUB_TOKEN: 't',
        COREPACK_HOME: '/c',
        XDG_CONFIG_HOME: '/x',
        SSH_AUTH_SOCK: '/s',
        GIT_ASKPASS: 'a',
        GH_TOKEN: 't',
        NPM_TOKEN: 't',
        npm_config__auth: 'a',
        MY_API_KEY: 'k',
        ANTHROPIC_API_KEY: 'k',
        DATABASE_URL: 'postgres://u:p@h/db',
        TWIN_CDP_PORT: '9222',
        TWIN_HOME: '/h',
        HTTPS_PROXY: 'http://u:p@proxy',
        GIT_CONFIG_PARAMETERS: "'core.fsmonitor=evil'",
        NODE_OPTIONS: '--require /evil.js',
        KEEP_ME: 'no',
      },
      '/scratch/s1',
    );
    for (const k of [
      'SSH_AUTH_SOCK',
      'GIT_ASKPASS',
      'GH_TOKEN',
      'NPM_TOKEN',
      'npm_config__auth',
      'MY_API_KEY',
      'ANTHROPIC_API_KEY',
      'DATABASE_URL',
      'TWIN_CDP_PORT',
      'TWIN_HOME',
      'HTTPS_PROXY',
      'GIT_CONFIG_PARAMETERS',
      'NODE_OPTIONS',
      'KEEP_ME',
      'MISE_GITHUB_TOKEN',
    ])
      expect(env[k], k).toBeUndefined();
    for (const [k, v] of Object.entries({
      PATH: '/usr/bin',
      HOME: '/home/me',
      USER: 'me',
      LOGNAME: 'me',
      SHELL: '/bin/zsh',
      LANG: 'ja_JP.UTF-8',
      LC_ALL: 'C',
      TERM: 'xterm',
      TZ: 'Asia/Tokyo',
      MISE_DATA_DIR: '/m',
      COREPACK_HOME: '/c',
      XDG_CONFIG_HOME: '/x',
    }))
      expect(env[k], k).toBe(v);
    expect(env.TMPDIR).toBe('/scratch/s1');
    expect(env.npm_config_store_dir).toBe('/scratch/s1/pnpm-store');
    expect(env.pnpm_config_store_dir).toBe('/scratch/s1/pnpm-store');
    expect(env.npm_config_cache).toBe('/scratch/s1/npm-cache');
    expect(env.XDG_CACHE_HOME).toBe('/scratch/s1/cache');
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
  });

  it('twin が足す値（git の設定の変数）は、許可の一覧に関わらず渡す', () => {
    const env = buildSandboxedEnv({ PATH: '/usr/bin' }, '/scratch/s1', {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.hooksPath',
      GIT_CONFIG_VALUE_0: '/dev/null',
    });
    expect(env.GIT_CONFIG_COUNT).toBe('1');
    expect(env.GIT_CONFIG_KEY_0).toBe('core.hooksPath');
  });
});

describe('呼び出し（spawn を差し替える）', () => {
  it('sandbox-exec で包み、scratch を作って終わりに消す', async () => {
    const dir = tmp('cwd');
    let seen: { file: string; args: string[]; env: Record<string, string> };
    let scratch = '';
    const fake: SandboxSpawn = async (file, args, o) => {
      seen = { file, args, env: o.env };
      scratch = o.env.TMPDIR as string;
      expect(fs.existsSync(scratch)).toBe(true);
      return 'out';
    };
    const out = await runSandboxedScript('echo hi', dir, {
      twinHome: tmp('home'),
      baseEnv: { GH_TOKEN: 't', LANG: '1' },
      env: { EXTRA: 'e' },
      spawn: fake,
    });
    expect(out).toBe('out');
    expect(seen!.file).toBe('/usr/bin/sandbox-exec');
    expect(seen!.args.slice(2)).toEqual(['/bin/sh', '-c', 'echo hi']);
    expect(seen!.env.GH_TOKEN).toBeUndefined();
    expect(seen!.env.LANG).toBe('1');
    expect(seen!.env.EXTRA).toBe('e');
    expect(fs.existsSync(scratch)).toBe(false);
  });

  it('最初のコマンドの前に、同じプロファイルで /usr/bin/true を動かして確かめる（1 回の呼び出しで 1 回だけ）', async () => {
    const seen: string[][] = [];
    await runSandboxedScripts([{ script: 'a' }, { script: 'b' }], tmp('cwd'), {
      twinHome: tmp('home'),
      spawn: async (_f, args) => {
        seen.push(args);
        return '';
      },
    });
    expect(seen).toHaveLength(3);
    expect(seen[0]?.slice(2)).toEqual(['/usr/bin/true']);
    expect(seen[0]?.[1]).toBe(seen[1]?.[1]);
    expect(seen.slice(1).map((a) => a.slice(2))).toEqual([
      ['/bin/sh', '-c', 'a'],
      ['/bin/sh', '-c', 'b'],
    ]);
  });

  it('確かめが失敗したら（起動できない）、コマンドは動かさず SandboxUnavailableError にする', async () => {
    const ran: string[] = [];
    const run = (fail: Error) =>
      runSandboxedScript('echo hi', tmp('cwd'), {
        twinHome: tmp('home'),
        spawn: async (_f, args) => {
          ran.push(args.slice(2).join(' '));
          throw fail;
        },
      });
    await expect(
      run(Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })),
    ).rejects.toBeInstanceOf(SandboxUnavailableError);
    await expect(run(new Error('exit 71'))).rejects.toBeInstanceOf(
      SandboxUnavailableError,
    );
    expect(ran).toEqual(['/usr/bin/true', '/usr/bin/true']);
  });

  it('コマンドが sandbox-exec: で始まる文字列を出して失敗しても、ただのコマンドの失敗（サンドボックス不可ではない）', async () => {
    const err = await runSandboxedScript('x', tmp('cwd'), {
      twinHome: tmp('home'),
      spawn: async (_f, args) => {
        if (args[2] === '/usr/bin/true') return '';
        throw new Error('sandbox-exec: fake message');
      },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(SandboxUnavailableError);
  });

  it('spawn が失敗しても scratch を消す', async () => {
    let scratch = '';
    await expect(
      runSandboxedScript('x', tmp('cwd'), {
        twinHome: tmp('home'),
        spawn: async (_f, a, o) => {
          scratch = o.env.TMPDIR as string;
          if (a[2] === '/usr/bin/true') return '';
          throw new Error('boom');
        },
      }),
    ).rejects.toThrow('boom');
    expect(fs.existsSync(scratch)).toBe(false);
  });
});

it.each([true, false])(
  '中止と作業場所の失敗が重なったら、中止扱いのまま秘密を伏せた失敗を残す（ログへ書ける %s）',
  async (writable) => {
    const home = new TwinHome(tmp('home'));
    home.ensure();
    home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
    const workspaces = fakeWorkspaces(() => home.dir);
    const work = Promise.withResolvers<string>();
    const ensure = vi.spyOn(workspaces, 'ensure').mockReturnValue(work.promise);
    const events: RunEvent[] = [];
    const service = new TwinService(
      home,
      { onRunEvent: (e) => events.push(e), onRunState: () => {} },
      {
        tracker: new Tracker(fakeGitHub().gh),
        workspaces,
        run: { exec: fakeExec({}).exec, agent: scriptedAgent([]).agent },
      },
    );
    const id = 'me/app#1';
    await service.runTicket(id, { mode: 'subscription' });
    await vi.waitFor(() => expect(ensure).toHaveBeenCalled());
    await service.stopRun(id);
    if (!writable) {
      fs.renameSync(home.file('logs'), home.file('old-logs'));
      fs.writeFileSync(home.file('logs'), '');
    }
    work.reject(new Error('ENOSPC: sk-ant-abcdefgh1234'));
    await vi.waitFor(async () =>
      expect((await service.runState()).active).toHaveLength(0),
    );
    expect((await service.runState()).last[id]).toBe('canceled');
    for (const log of writable
      ? [events, await service.runLog(id)]
      : [events]) {
      expect(log.filter((e) => e.kind === 'error').map((e) => e.text)).toEqual([
        'ENOSPC: [秘匿]',
      ]);
    }
  },
);

/** macOS は sandbox の中から sandbox-exec を重ねて呼べない。リポジトリのテストを verify として動かしたときは、ここを飛ばす */
const canSandbox = (() => {
  if (process.platform !== 'darwin') return false;
  try {
    execFileSync(
      SANDBOX_EXEC,
      ['-p', '(version 1)(allow default)', '/usr/bin/true'],
      { stdio: 'ignore' },
    );
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!canSandbox)('実際に sandbox-exec で動かす', () => {
  it('after_create の実行中に本人が止めたら失敗にしない', async () => {
    const home = new TwinHome(tmp('home'));
    home.ensure();
    home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
    const workspace = tmp('ws');
    const g = fakeGitHub();
    g.setWorkflow(
      '---\nhooks:\n  after_create: "touch ready && sleep 10"\n---\n',
    );
    const events: RunEvent[] = [];
    const service = new TwinService(
      home,
      { onRunEvent: (e) => events.push(e), onRunState: () => {} },
      {
        tracker: new Tracker(g.gh),
        workspaces: fakeWorkspaces(() => workspace),
        run: {
          exec: fakeExec({ ahead: 1 }).exec,
          agent: scriptedAgent([]).agent,
        },
      },
    );
    const id = 'me/app#1';
    await service.runTicket(id, { mode: 'subscription' });
    await vi.waitFor(
      () =>
        expect(
          fs.existsSync(path.join(workspace, 'ready')),
          JSON.stringify(events),
        ).toBe(true),
      { timeout: 3000 },
    );
    await service.stopRun(id);
    await vi.waitFor(async () =>
      expect((await service.runState()).active).toHaveLength(0),
    );
    expect((await service.runState()).last[id], JSON.stringify(events)).toBe(
      'canceled',
    );
    expect(events.some((e) => e.kind === 'error')).toBe(false);
  });

  const setup = () => {
    const cwd = tmp('cwd');
    fs.mkdirSync(path.join(cwd, '.git'));
    const cred = tmp('cred');
    fs.writeFileSync(path.join(cred, 'id'), 'SECRET');
    const outside = tmp('outside');
    const run = (script: string, over: Record<string, unknown> = {}) =>
      runSandboxedScript(script, cwd, {
        twinHome: tmp('home'),
        credentialPaths: [cred],
        ...over,
      });
    return { cwd, cred, outside, run };
  };

  it('資格情報の置き場は読めない', async () => {
    const { cred, run } = setup();
    await expect(run(`cat ${cred}/id`)).rejects.toThrow();
    expect(await run('echo ok')).toBe('ok\n');
  });

  it('cwd には書け、その外と .git には書けない', async () => {
    const { cwd, outside, run } = setup();
    await run('echo x > in.txt');
    expect(fs.readFileSync(path.join(cwd, 'in.txt'), 'utf8')).toBe('x\n');
    await expect(run(`echo x > ${outside}/out.txt`)).rejects.toThrow();
    expect(fs.existsSync(path.join(outside, 'out.txt'))).toBe(false);
    await expect(run('echo x > .git/x')).rejects.toThrow();
    expect(fs.existsSync(path.join(cwd, '.git/x'))).toBe(false);
  });

  it('同じ一時ディレクトリにある、ほかの実行（twin-run-*）とコマンドのサンドボックス（twin-sandbox-*）のディレクトリには書けない', async () => {
    const { run } = setup();
    for (const prefix of ['run', 'sandbox']) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), `twin-${prefix}-`));
      await expect(run(`echo x > ${dir}/gh-alias`)).rejects.toThrow();
      expect(fs.existsSync(path.join(dir, 'gh-alias'))).toBe(false);
    }
  });

  it('.git がファイルのときも書き換えられない', async () => {
    const cwd = tmp('cwd');
    fs.writeFileSync(path.join(cwd, '.git'), 'gitdir: /elsewhere\n');
    await expect(
      runSandboxedScript('echo evil > .git', cwd, { twinHome: tmp('home') }),
    ).rejects.toThrow();
    expect(fs.readFileSync(path.join(cwd, '.git'), 'utf8')).toBe(
      'gitdir: /elsewhere\n',
    );
  });

  it('scratch（TMPDIR）には書ける', async () => {
    const { run } = setup();
    expect(await run('echo x > "$TMPDIR/t" && cat "$TMPDIR/t"')).toBe('x\n');
  });

  it('TWIN_HOME の中の cwd は読み書きでき、TWIN_HOME のほかの場所は読めない', async () => {
    const home = tmp('home');
    fs.writeFileSync(path.join(home, 'secret'), 'S');
    const cwd = path.join(home, 'state', 'verify', 'v-1');
    fs.mkdirSync(cwd, { recursive: true });
    const run = (script: string) =>
      runSandboxedScript(script, cwd, { twinHome: home, credentialPaths: [] });
    expect(await run('echo x > f && cat f')).toBe('x\n');
    await expect(run(`cat ${home}/secret`)).rejects.toThrow();
    expect(await run(`stat ${home}/state >/dev/null && echo ok`)).toBe('ok\n');
    await expect(run(`ls ${home}/state`)).rejects.toThrow();
  });

  it('外した環境変数は見えない', async () => {
    const { run } = setup();
    const out = await run('echo "[$GH_TOKEN][$SSH_AUTH_SOCK][$LANG]"', {
      baseEnv: {
        GH_TOKEN: 't',
        SSH_AUTH_SOCK: '/s',
        LANG: 'k',
        PATH: '/usr/bin:/bin',
      },
    });
    expect(out).toBe('[][][k]\n');
  });

  it('Unix ソケットに繋げない（使い捨ての ssh-agent で確かめる）', async () => {
    const { run } = setup();
    const dir = tmp('agent');
    const sock = path.join(dir, 'a.sock');
    const agent = spawn('ssh-agent', ['-D', '-a', sock], { stdio: 'ignore' });
    try {
      for (let i = 0; i < 50 && !fs.existsSync(sock); i++)
        await new Promise((r) => setTimeout(r, 50));
      // 対照: sandbox の外では、エージェントに繋がる（鍵が無いと言われる）
      let outsideMsg = '';
      try {
        execFileSync('ssh-add', ['-l'], {
          env: { ...process.env, SSH_AUTH_SOCK: sock },
          stdio: 'pipe',
        });
      } catch (e) {
        outsideMsg = String((e as { stdout?: Buffer }).stdout);
      }
      expect(outsideMsg).toContain('no identities');
      const err = await run(`SSH_AUTH_SOCK=${sock} ssh-add -l 2>&1`).catch(
        (e: Error) => e.message,
      );
      expect(err).not.toContain('no identities');
      expect(err).toMatch(/Operation not permitted|connecting to agent/i);
    } finally {
      agent.kill();
    }
  });
  it('アプリを open で起動できない（起動されたアプリは、サンドボックスの外で動いてしまう）', async () => {
    const { cwd, outside, run } = setup();
    const app = path.join(cwd, 'X.app');
    fs.mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true });
    fs.writeFileSync(
      path.join(app, 'Contents/Info.plist'),
      '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>X</string><key>CFBundleIdentifier</key><string>twin.test.probe</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>',
    );
    const marker = path.join(outside, 'launched');
    fs.writeFileSync(
      path.join(app, 'Contents/MacOS/X'),
      `#!/bin/sh\ntouch ${marker}\n`,
      { mode: 0o755 },
    );
    const launched = async () => {
      for (let i = 0; i < 40 && !fs.existsSync(marker); i++)
        await new Promise((r) => setTimeout(r, 100));
      return fs.existsSync(marker);
    };
    await run('open ./X.app').catch(() => undefined);
    expect(await launched()).toBe(false);
    // 対照: サンドボックスの外なら、同じアプリは起動する（この確かめが空振りでないことの確認）
    execFileSync('open', [app]);
    expect(await launched()).toBe(true);
  }, 20_000);

  it('アプリの設定（defaults）を書けない', async () => {
    const { run } = setup();
    try {
      await expect(run('defaults write twin.test.probe k v')).rejects.toThrow();
      expect(() =>
        execFileSync('defaults', ['read', 'twin.test.probe'], {
          stdio: 'ignore',
        }),
      ).toThrow();
    } finally {
      try {
        execFileSync('defaults', ['delete', 'twin.test.probe'], {
          stdio: 'ignore',
        });
      } catch {
        // 作られていなければ消すものも無い
      }
    }
  });

  it('twin 自身（呼び出し元）のプロセスにシグナルを送れない', async () => {
    const { run } = setup();
    expect(() => process.kill(process.pid, 0)).not.toThrow();
    await expect(run(`kill -0 ${process.pid}`)).rejects.toThrow();
    // 同じサンドボックスの中のプロセスには送れる
    expect(await run('sleep 5 & kill -0 $! && kill $! && echo ok')).toBe(
      'ok\n',
    );
  });

  it('クリップボードを読めない', async () => {
    const { run } = setup();
    const outside = execFileSync('pbpaste').toString();
    const inside = await run('pbpaste').catch(() => '');
    // 外で中身があるなら、中では読めていないこと。空なら、失敗するか空のまま
    expect(inside).toBe('');
    expect(inside).not.toBe(outside === '' ? 'x' : outside);
  });

  it('別の端末（/dev/ttysNNN）を開いて書けない', async () => {
    const { run } = setup();
    const mine = fs
      .readdirSync('/dev')
      .filter((n) => /^ttys\d+$/.test(n))
      .map((n) => `/dev/${n}`)
      .find((n) => {
        try {
          fs.accessSync(n, fs.constants.W_OK);
          return true;
        } catch {
          return false;
        }
      });
    // 書き込める端末が 1 つも無い環境（CI など）では、確かめる相手がいない
    if (!mine) return;
    // 何も書かずに開くだけ。対照: 外では開ける
    execFileSync('/bin/sh', ['-c', `: >> ${mine}`]);
    await expect(run(`: >> ${mine}`)).rejects.toThrow();
  });

  it('コマンドが残した背景のプロセスは、終わったあとに残らない', async () => {
    const { cwd, run } = setup();
    await run('sleep 300 & echo $! > pid');
    const pid = Number(fs.readFileSync(path.join(cwd, 'pid'), 'utf8'));
    expect(pid).toBeGreaterThan(1);
    for (let i = 0; i < 40 && alive(pid); i++)
      await new Promise((r) => setTimeout(r, 50));
    expect(alive(pid)).toBe(false);
  }, 20_000);

  it('時間を超えたら、プロセスごと止めて、時間切れだと分かるメッセージで失敗する', async () => {
    const { cwd, run } = setup();
    const err = await run('sleep 300 & echo $! > pid; sleep 300', {
      timeoutMs: 700,
    }).catch((e: Error) => e);
    expect((err as Error).message).toContain('時間を超えた');
    expect(err).not.toBeInstanceOf(SandboxUnavailableError);
    const pid = Number(fs.readFileSync(path.join(cwd, 'pid'), 'utf8'));
    for (let i = 0; i < 40 && alive(pid); i++)
      await new Promise((r) => setTimeout(r, 50));
    expect(alive(pid)).toBe(false);
  }, 20_000);

  it('中断されたら、プロセスごと止める', async () => {
    const { cwd, run } = setup();
    const ac = new AbortController();
    const p = run('sleep 300 & echo $! > pid; sleep 300', {
      signal: ac.signal,
    }).catch((e: Error) => e);
    for (let i = 0; i < 40 && !fs.existsSync(path.join(cwd, 'pid')); i++)
      await new Promise((r) => setTimeout(r, 50));
    ac.abort();
    expect(await p).toBeInstanceOf(Error);
    const pid = Number(fs.readFileSync(path.join(cwd, 'pid'), 'utf8'));
    for (let i = 0; i < 40 && alive(pid); i++)
      await new Promise((r) => setTimeout(r, 50));
    expect(alive(pid)).toBe(false);
  }, 20_000);

  it('コマンドが sandbox-exec: で始まる文字列を出して失敗しても、サンドボックス不可とは扱わない', async () => {
    const { run } = setup();
    const err = await run('echo "sandbox-exec: fake" >&2; exit 1').catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(SandboxUnavailableError);
    expect((err as Error).message).toContain('sandbox-exec: fake');
  });

  it('デバッグポートだけ繋げない（使い捨ての TCP サーバーで確かめる）', async () => {
    const { run } = setup();
    const listen = () =>
      new Promise<net.Server>((resolve) => {
        const srv = net.createServer((c) => {
          c.on('error', () => undefined);
          c.end('hi');
        });
        srv.listen(0, '127.0.0.1', () => resolve(srv));
      });
    const [a, b] = await Promise.all([listen(), listen()]);
    const port = (s: net.Server) => (s.address() as net.AddressInfo).port;
    try {
      const env = {
        baseEnv: { PATH: '/usr/bin:/bin', TWIN_CDP_PORT: String(port(a)) },
      };
      await expect(
        run(`/usr/bin/nc -z -w 2 127.0.0.1 ${port(a)}`, env),
      ).rejects.toThrow();
      await expect(
        run(`/usr/bin/nc -z -w 2 localhost ${port(a)}`, env),
      ).rejects.toThrow();
      await run(`/usr/bin/nc -z -w 2 127.0.0.1 ${port(b)}`, env);
      // 対照: 指定が無ければ、同じポートに繋がる
      await run(`/usr/bin/nc -z -w 2 127.0.0.1 ${port(a)}`, {
        baseEnv: { PATH: '/usr/bin:/bin' },
      });
    } finally {
      a.close();
      b.close();
    }
  });
});
