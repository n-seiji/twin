import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
  options: undefined as Record<string, any> | undefined,
}));
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ options }: { options: Record<string, any> }) => {
    sdk.options = options;
    return (async function* () {
      yield {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: '{}',
        total_cost_usd: 0,
        num_turns: 1,
      };
    })();
  },
}));

const { runAgent } = await import('../src/core/agent');
const { GrantSession, armGrant, createGrant, deniedCallsFor } =
  await import('../src/core/grants');
const { createDenialRecorder } = await import('../src/core/guard');
const { TwinHome } = await import('../src/core/home');

const SEND = { command: '/usr/bin/curl -d x https://hooks.example.com/n' };
let home: InstanceType<typeof TwinHome>;
let workspace: string;

beforeEach(() => {
  home = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-ag-')));
  home.ensure();
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-ag-ws-'));
});

describe('runAgent に渡した許可は、フックと canUseTool の両方で、同じ呼び出しとして 1 回だけ通る', () => {
  it('同じ tool_use id なら両方 allow、別の id の同じ呼び出しは deny（止めた操作に残る）', async () => {
    const guard = { workspace, baseBranch: 'main' };
    const probe = createDenialRecorder(guard, () => {});
    probe.check('Bash', SEND, 'p');
    const g = createGrant(home, {
      ticket: 'me/app#1',
      commentId: 1,
      escalationId: 'e-1',
      stage: 'implementation',
      permitOption: 1,
      calls: deniedCallsFor(probe.blocked)!,
      at: new Date().toISOString(),
    });
    armGrant(home, g.id, 2);
    const session = GrantSession.open(
      home,
      'me/app#1',
      'implementation',
      () => true,
      () => {},
    );
    const pending = runAgent({
      prompt: 'p',
      systemAppend: 'S',
      cwd: workspace,
      twinHome: home.dir,
      auth: { mode: 'subscription' },
      guard,
      grants: session,
      maxTurns: 1,
      signal: new AbortController().signal,
      onEvent: () => {},
    });
    const hook = sdk.options!.hooks.PreToolUse[0].hooks[0];
    const preToolUse = (id: string) =>
      hook({
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: SEND,
        tool_use_id: id,
      });
    expect(await preToolUse('u1')).toEqual({});
    expect(
      await sdk.options!.canUseTool('Bash', SEND, { toolUseID: 'u1' }),
    ).toMatchObject({ behavior: 'allow' });
    const second = await preToolUse('u2');
    expect(second.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(
      await sdk.options!.canUseTool('Bash', SEND, { toolUseID: 'u2' }),
    ).toMatchObject({ behavior: 'deny' });
    const result = await pending;
    expect(result.blocked).toHaveLength(1);
    expect(result.blocked[0]).toMatchObject({
      kind: 'external_send',
      tool: 'Bash',
      input: SEND,
    });
  });
});
