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

const { runAgent } = await import('../src/core/agent');

const run = (over: Record<string, unknown> = {}) =>
  runAgent({
    prompt: 'p',
    systemAppend: 'S',
    cwd: '/tmp/x',
    twinHome: '/tmp/home',
    auth: { mode: 'subscription' },
    guard: { workspace: '/tmp/x', baseBranch: 'main', readOnly: true },
    maxTurns: 1,
    signal: new AbortController().signal,
    onEvent: () => {},
    ...over,
  });

beforeEach(() => {
  sdk.options = undefined;
  sdk.messages = [
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: '答え',
      total_cost_usd: 0.02,
      num_turns: 1,
    },
  ];
});

describe('runAgent の noTools（道具を渡さずに答えさせる）', () => {
  it('組み込みの道具、MCP、ユーザーの設定（フックなど）をすべて無効にし、文章の答えを返す', async () => {
    const r = await run({ noTools: true });
    expect(sdk.options?.tools).toEqual([]);
    expect(sdk.options?.strictMcpConfig).toBe(true);
    expect(sdk.options?.mcpServers).toBeUndefined();
    expect(sdk.options?.settingSources).toEqual([]);
    expect(sdk.options?.outputFormat).toBeUndefined();
    expect(sdk.options?.systemPrompt).toBe('S');
    expect(r).toMatchObject({ ok: true, text: '答え', costUsd: 0.02 });
  });

  it('それでも道具が呼ばれたら、読むだけの道具も含めて、すべて断る（二重の備え）', async () => {
    await run({ noTools: true });
    for (const [tool, input] of [
      ['Bash', { command: 'ls' }],
      ['Read', { file_path: '/tmp/x/a.txt' }],
      ['WebFetch', { url: 'https://example.com' }],
      ['mcp__x__y', {}],
    ] as const) {
      const d = await sdk.options?.canUseTool(tool, input, { toolUseID: 't' });
      expect(d.behavior).toBe('deny');
      const h = await sdk.options?.hooks.PreToolUse[0].hooks[0]({
        hook_event_name: 'PreToolUse',
        tool_name: tool,
        tool_input: input,
        tool_use_id: 't',
      });
      expect(h.hookSpecificOutput.permissionDecision).toBe('deny');
    }
  });

  it('noTools でない呼び出し（実行）は、従来のまま: 道具の指定も設定の無効化もしない', async () => {
    await run({ schema: { type: 'object' } });
    expect(sdk.options?.tools).toBeUndefined();
    expect(sdk.options?.strictMcpConfig).toBeUndefined();
    expect(sdk.options?.settingSources).toEqual(['user', 'project', 'local']);
    expect(sdk.options?.systemPrompt).toMatchObject({
      type: 'preset',
      append: 'S',
    });
    expect(sdk.options?.outputFormat).toEqual({
      type: 'json_schema',
      schema: { type: 'object' },
    });
  });

  it('noTools で、開始のメッセージにツールか MCP サーバーがあれば、答えを使わずに中止する', async () => {
    for (const init of [
      { tools: ['Bash'], mcp_servers: [] },
      { tools: [], mcp_servers: [{ name: 'slack', status: 'connected' }] },
    ]) {
      sdk.messages = [
        { type: 'system', subtype: 'init', ...init },
        ...sdk.messages.slice(-1),
      ];
      const r = await run({ noTools: true });
      expect(r.ok).toBe(false);
      expect(r.text).toBeUndefined();
      expect(r.error).toContain('道具が有効');
    }
  });

  it('noTools で、開始のメッセージのツールと MCP サーバーが空なら、そのまま答える', async () => {
    sdk.messages = [
      { type: 'system', subtype: 'init', tools: [], mcp_servers: [] },
      ...sdk.messages,
    ];
    expect(await run({ noTools: true })).toMatchObject({
      ok: true,
      text: '答え',
    });
  });

  it('noTools でない呼び出しは、開始のメッセージに道具があっても止めない', async () => {
    sdk.messages = [
      { type: 'system', subtype: 'init', tools: ['Bash'], mcp_servers: [] },
      ...sdk.messages,
    ];
    expect(await run({})).toMatchObject({ ok: true });
  });

  it('noTools でない呼び出し（チケットの実行）が SDK に渡す options は、これまでと同じ（キーと値を固定）', async () => {
    await run({ twinHome: '/tmp/home' });
    const o = sdk.options ?? {};
    expect(Object.keys(o).sort()).toEqual(
      [
        'abortController',
        'canUseTool',
        'cwd',
        'env',
        'hooks',
        'maxBudgetUsd',
        'maxTurns',
        'model',
        'pathToClaudeCodeExecutable',
        'permissionMode',
        'sandbox',
        'settingSources',
        'systemPrompt',
      ].sort(),
    );
    expect(o).toMatchObject({
      cwd: '/tmp/x',
      maxTurns: 1,
      permissionMode: 'default',
      settingSources: ['user', 'project', 'local'],
      systemPrompt: { type: 'preset', preset: 'claude_code', append: 'S' },
    });
    expect(o.sandbox).toMatchObject({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: false,
    });
  });
});
