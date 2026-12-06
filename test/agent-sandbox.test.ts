import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
  options: undefined as Record<string, any> | undefined,
  messages: [] as unknown[],
}));
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ options }: { options: Record<string, any> }) => {
    sdk.options = options;
    return (async function* () {
      for (const m of sdk.messages) yield m;
    })();
  },
}));

const { gitCommonDir, runAgent, sandboxFor } =
  await import('../src/core/agent');

const tmp = (prefix: string) =>
  fs.mkdtempSync(path.join(os.tmpdir(), `twin-${prefix}-`));

describe('sandboxFor（エージェントのシェルの OS サンドボックス）', () => {
  const workspace = '/work/app-1';
  const twinHome = '/Users/me/Library/Application Support/twin';
  const s = sandboxFor(workspace, twinHome);

  it('必ずサンドボックスの中で動かし、使えないときも、サンドボックスの外では動かさない', () => {
    expect(s.enabled).toBe(true);
    expect(s.failIfUnavailable).toBe(true);
    expect(s.allowUnsandboxedCommands).toBe(false);
  });

  it('サンドボックスの中のコマンドも、ガード（canUseTool）を通す', () => {
    expect(s.autoAllowBashIfSandboxed).toBe(false);
  });

  it('書けるのは作業用のコピーと一時ディレクトリで、TWIN_HOME は明示して書けなくする', () => {
    expect(s.filesystem?.allowWrite).toContain(workspace);
    expect(s.filesystem?.allowWrite).toContain(os.tmpdir());
    expect(s.filesystem?.allowWrite).toContain('/tmp');
    expect(s.filesystem?.denyWrite).toContain(twinHome);
    expect(s.filesystem?.allowWrite).not.toContain(twinHome);
    expect(s.filesystem?.allowWrite).not.toContain(os.homedir());
  });

  it('ネットワークは絞らない（gh、パッケージの取得、fetch を使うため）', () => {
    expect(s.network?.allowedDomains).toBeUndefined();
    expect(s.network?.strictAllowlist).toBeUndefined();
    expect(s.network?.deniedDomains).toBeUndefined();
  });

  it('git の共通ディレクトリ（worktree のコミットの書き込み先）を足せる', () => {
    expect(
      sandboxFor(workspace, twinHome, '/root/app/.git').filesystem?.allowWrite,
    ).toContain('/root/app/.git');
  });
});

describe('gitCommonDir', () => {
  it('worktree の .git ファイルから、root clone の .git を読む', () => {
    const root = tmp('root');
    const ws = tmp('ws');
    fs.mkdirSync(path.join(root, '.git/worktrees/w'), { recursive: true });
    fs.writeFileSync(path.join(root, '.git/worktrees/w/commondir'), '../..\n');
    fs.writeFileSync(
      path.join(ws, '.git'),
      `gitdir: ${path.join(root, '.git/worktrees/w')}\n`,
    );
    expect(gitCommonDir(ws)).toBe(fs.realpathSync(path.join(root, '.git')));
  });

  it('普通のリポジトリは、その .git', () => {
    const ws = tmp('plain');
    fs.mkdirSync(path.join(ws, '.git'));
    expect(gitCommonDir(ws)).toBe(path.join(ws, '.git'));
  });

  it('git のコピーでなければ undefined', () => {
    expect(gitCommonDir(tmp('none'))).toBeUndefined();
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
