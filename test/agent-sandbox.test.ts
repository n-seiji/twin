import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
  options: undefined as Record<string, any> | undefined,
  messages: [] as unknown[],
  /** 実行の途中で、実行ごとのディレクトリがあったか */
  runDirExisted: undefined as boolean | undefined,
  /** 実行の途中で、TMPDIR のディレクトリがあったか */
  tmpExisted: undefined as boolean | undefined,
}));
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ options }: { options: Record<string, any> }) => {
    sdk.options = options;
    return (async function* () {
      sdk.runDirExisted = Boolean(
        options.env?.GH_CONFIG_DIR &&
        fs.existsSync(path.dirname(options.env.GH_CONFIG_DIR)),
      );
      sdk.tmpExisted = Boolean(
        options.env?.TMPDIR && fs.existsSync(options.env.TMPDIR),
      );
      for (const m of sdk.messages) yield m;
    })();
  },
}));

const { runAgent, sandboxFor } = await import('../src/core/agent');
const { OWNER_CREDENTIAL_PATHS } = await import('../src/core/guard');

const tmp = (prefix: string) =>
  fs.mkdtempSync(path.join(os.tmpdir(), `twin-${prefix}-`));

describe('sandboxFor（エージェントのシェルの OS サンドボックス）', () => {
  const workspace = '/work/app-1';
  const twinHome = '/Users/me/Library/Application Support/twin';
  const runDir = path.join(os.tmpdir(), 'twin-run-mine');
  const s = sandboxFor(workspace, twinHome, runDir);

  it('必ずサンドボックスの中で動かし、使えないときも、サンドボックスの外では動かさない', () => {
    expect(s.enabled).toBe(true);
    expect(s.failIfUnavailable).toBe(true);
    expect(s.allowUnsandboxedCommands).toBe(false);
  });

  it('サンドボックスの中のコマンドも、ガード（canUseTool）を通す', () => {
    expect(s.autoAllowBashIfSandboxed).toBe(false);
  });

  it('書けるのは作業用のコピーと、この実行だけのディレクトリで、TWIN_HOME は明示して書けなくする', () => {
    expect(s.filesystem?.allowWrite).toContain(workspace);
    expect(s.filesystem?.allowWrite).toContain(runDir);
    expect(s.filesystem?.denyWrite).toContain(twinHome);
    expect(s.filesystem?.allowWrite).not.toContain(twinHome);
    expect(s.filesystem?.allowWrite).not.toContain(os.homedir());
  });

  it('共有の一時ディレクトリは書けない（ほかの実行の gh の設定やパッケージの置き場を書き換えられてしまう）', () => {
    const allow = s.filesystem?.allowWrite ?? [];
    for (const shared of [os.tmpdir(), '/tmp', '/var/tmp'])
      expect(allow).not.toContain(shared);
    // どの許可も、ほかの実行（twin-run-*）や、コマンドのサンドボックス（twin-sandbox-*）のディレクトリを含まない
    for (const sibling of ['twin-run-other/gh', 'twin-sandbox-x/pnpm-store']) {
      const target = path.join(os.tmpdir(), sibling);
      for (const a of allow)
        expect(target === a || target.startsWith(a + path.sep)).toBe(false);
    }
  });

  it('pnpm が /tmp に決め打ちで作るロックの置き場だけは書ける（コマンドのサンドボックスと同じ）', () => {
    const uid = process.getuid?.() ?? 0;
    expect(s.filesystem?.allowWrite).toEqual(
      expect.arrayContaining([
        `/private/tmp/pnpm-dir-locks-${uid}`,
        `/tmp/pnpm-dir-locks-${uid}`,
      ]),
    );
  });

  it('TWIN_HOME は読めなくする（承認・確認・答えの記録と、デバッグポートの番号がある）', () => {
    expect(s.filesystem?.denyRead).toContain(twinHome);
    expect(s.filesystem?.denyRead).not.toContain(workspace);
  });

  it('本人の資格情報の置き場は、いつでも読めなくする（読む道具のガードと同じ一覧）', () => {
    const home = os.homedir();
    expect(s.filesystem?.denyRead).toEqual(
      expect.arrayContaining([twinHome, ...OWNER_CREDENTIAL_PATHS]),
    );
    expect(s.filesystem?.denyRead).toContain(path.join(home, '.ssh'));
    expect(s.filesystem?.denyRead).toContain(path.join(home, '.aws'));
    // git が読む全体の設定は読めるまま
    expect(s.filesystem?.denyRead).not.toContain(path.join(home, '.gitconfig'));
  });

  it('ネットワークは絞らない（gh、パッケージの取得、fetch を使うため）', () => {
    expect(s.network?.allowedDomains).toBeUndefined();
    expect(s.network?.strictAllowlist).toBeUndefined();
    expect(s.network?.deniedDomains).toBeUndefined();
  });

  it('共有のパッケージキャッシュには書けない（毒を入れると、あとで本体の pnpm install が動かしてしまう）', () => {
    const home = os.homedir();
    for (const d of [
      '.npm',
      '.cache',
      '.local/state',
      '.local/share/pnpm',
      'Library/Caches',
      'Library/pnpm',
    ])
      expect(s.filesystem?.allowWrite).not.toContain(path.join(home, d));
  });

  describe('git（worktree のコミットに要る分だけ書ける）', () => {
    const git = {
      commonDir: '/root/app/.git',
      gitDir: '/root/app/.git/worktrees/ws',
      branch: 'twin/app-1',
      baseBranch: 'main',
    };
    const g = sandboxFor(
      workspace,
      twinHome,
      path.join(os.tmpdir(), 'twin-run-mine'),
      git,
    ).filesystem!;

    it('コミットに要る場所だけ書ける', () => {
      expect(g.allowWrite).toEqual(
        expect.arrayContaining([
          '/root/app/.git/objects',
          '/root/app/.git/refs/heads/twin/app-1',
          '/root/app/.git/refs/heads/twin/app-1.lock',
          '/root/app/.git/logs/refs/heads/twin/app-1',
          '/root/app/.git/worktrees/ws',
          '/root/app/.git/packed-refs.lock',
        ]),
      );
    });

    it('共通ディレクトリそのものは書けるようにしない（設定、フック、ほかの参照）', () => {
      expect(g.allowWrite).not.toContain('/root/app/.git');
      expect(g.allowWrite).not.toContain('/root/app/.git/refs');
      expect(g.allowWrite).not.toContain('/root/app/.git/refs/heads');
      expect(g.allowWrite).not.toContain('/root/app/.git/worktrees');
      expect(g.allowWrite).not.toContain('/root/app/.git/packed-refs');
    });

    it('本体の git が読む設定と参照は、許可の中でも書けなくする', () => {
      expect(g.denyWrite).toEqual(
        expect.arrayContaining([
          twinHome,
          '/work/app-1/.git',
          '/root/app/.git/config',
          '/root/app/.git/config.worktree',
          '/root/app/.git/hooks',
          '/root/app/.git/info',
          '/root/app/.git/HEAD',
          '/root/app/.git/packed-refs',
          '/root/app/.git/refs/remotes',
          '/root/app/.git/refs/heads/main',
          '/root/app/.git/refs/heads/main.lock',
          '/root/app/.git/objects/info',
          '/root/app/.git/worktrees/ws/commondir',
          '/root/app/.git/worktrees/ws/gitdir',
          '/root/app/.git/worktrees/ws/config.worktree',
        ]),
      );
    });
  });
});

describe('runAgent は、すべての実行でサンドボックスを有効にする', () => {
  beforeEach(() => {
    sdk.options = undefined;
    sdk.messages = [];
  });
  const base = () => ({
    prompt: 'p',
    systemAppend: '',
    cwd: tmp('cwd'),
    twinHome: '/twin-home',
    auth: { mode: 'subscription' as const },
    guard: { workspace: '/w', baseBranch: 'main' },
    schema: {},
    maxTurns: 1,
    signal: new AbortController().signal,
    onEvent: () => {},
  });

  it('SDK に渡す sandbox は、作業用のコピーと TWIN_HOME から作ったもの', async () => {
    sdk.messages = [
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: '{}',
        structured_output: {},
        total_cost_usd: 0,
        num_turns: 1,
      },
    ];
    const o = base();
    await runAgent(o);
    const sandbox = sdk.options?.sandbox;
    expect(sandbox.enabled).toBe(true);
    expect(sandbox.allowUnsandboxedCommands).toBe(false);
    expect(sandbox.failIfUnavailable).toBe(true);
    expect(sandbox.filesystem.allowWrite).toContain(o.cwd);
    expect(sandbox.filesystem.denyWrite).toContain('/twin-home');
  });

  it('キャッシュと gh の設定は、実行ごとの一時ディレクトリに向け、終わったら消す', async () => {
    sdk.messages = [
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: '{}',
        structured_output: {},
        total_cost_usd: 0,
        num_turns: 1,
      },
    ];
    await runAgent(base());
    const first = sdk.options?.env;
    expect(sdk.runDirExisted).toBe(true);
    const runDir = path.dirname(first.GH_CONFIG_DIR);
    expect(runDir.startsWith(os.tmpdir())).toBe(true);
    // 一時ディレクトリも、この実行のものに向ける。書けるのもそこだけで、共有の一時ディレクトリではない
    expect(first.TMPDIR).toBe(path.join(runDir, 'tmp'));
    expect(first.CLAUDE_CODE_TMPDIR).toBe(path.join(runDir, 'tmp'));
    expect(sdk.tmpExisted).toBe(true);
    expect(sdk.options?.sandbox.filesystem.allowWrite).toContain(runDir);
    expect(sdk.options?.sandbox.filesystem.allowWrite).not.toContain(
      os.tmpdir(),
    );
    for (const k of [
      'npm_config_store_dir',
      'pnpm_config_store_dir',
      'npm_config_cache',
      'pnpm_config_cache_dir',
      'XDG_CACHE_HOME',
      'XDG_STATE_HOME',
      'GH_CONFIG_DIR',
    ])
      expect(first[k].startsWith(`${runDir}${path.sep}`)).toBe(true);
    expect(fs.existsSync(runDir)).toBe(false);
    await runAgent(base());
    expect(path.dirname(sdk.options?.env.GH_CONFIG_DIR)).not.toBe(runDir);
  });

  it('appIdentity を渡すと、環境変数もサンドボックスも App の身元用になる', async () => {
    sdk.messages = [
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: '{}',
        structured_output: {},
        total_cost_usd: 0,
        num_turns: 1,
      },
    ];
    await runAgent({ ...base(), ghToken: 'ghs_app', appIdentity: true });
    expect(sdk.options?.env.GH_TOKEN).toBe('ghs_app');
    expect(sdk.options?.sandbox.filesystem.denyRead).toContain(
      path.join(os.homedir(), '.ssh'),
    );
  });

  it('サンドボックスを使えないときは、サンドボックスの外で動かさず、日本語で理由を返す', async () => {
    sdk.messages = [
      {
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        startup_failure_reason: 'sandbox_required_unavailable',
        errors: ['sandbox dependencies missing: bubblewrap'],
        total_cost_usd: 0,
        num_turns: 0,
      },
    ];
    const r = await runAgent(base());
    expect(r.ok).toBe(false);
    expect(r.error).toContain('サンドボックス');
    expect(r.error).toContain('動かしていません');
  });
});
