import { describe, expect, it, vi } from 'vitest';
import { addMcp, mcpAddArgs, parseMcpList } from '../src/core/mcp';

describe('parseMcpList', () => {
  it('`claude mcp list` の出力を読む', () => {
    const out = `Checking MCP server health…

sentry: https://mcp.sentry.dev/mcp (HTTP) - ⚠ Needs authentication
local: node server.js - ✓ Connected
claude.ai Notion: https://mcp.notion.com/mcp - ✓ Connected
broken: npx foo - × Failed to connect — CONNECTION_CLOSED: Connection closed`;
    const servers = parseMcpList(out);
    expect(servers.map((s) => [s.name, s.status, s.transport])).toEqual([
      ['sentry', 'needs_auth', 'http'],
      ['local', 'connected', undefined],
      ['claude.ai Notion', 'connected', undefined],
      ['broken', 'failed', undefined],
    ]);
    expect(servers[0]?.target).toBe('https://mcp.sentry.dev/mcp');
  });
});

describe('mcpAddArgs', () => {
  it('HTTP はユーザー設定に URL とヘッダーで足す', () => {
    expect(
      mcpAddArgs({
        name: 'sentry',
        transport: 'http',
        url: 'https://mcp.sentry.dev/mcp',
        headers: ['Authorization: Bearer x'],
      }),
    ).toEqual([
      'mcp',
      'add',
      '--scope',
      'user',
      '--transport',
      'http',
      '--header',
      'Authorization: Bearer x',
      'sentry',
      'https://mcp.sentry.dev/mcp',
    ]);
  });

  it('stdio はコマンドと環境変数で足す', () => {
    expect(
      mcpAddArgs({
        name: 'fs',
        transport: 'stdio',
        command: 'npx -y @x/server /tmp',
        env: ['API_KEY=abc'],
      }),
    ).toEqual([
      'mcp',
      'add',
      '--scope',
      'user',
      '-e',
      'API_KEY=abc',
      'fs',
      '--',
      'npx',
      '-y',
      '@x/server',
      '/tmp',
    ]);
  });

  it('おかしな入力は断る', () => {
    expect(() =>
      mcpAddArgs({ name: 'a b', transport: 'http', url: 'https://x' }),
    ).toThrow();
    expect(() =>
      mcpAddArgs({ name: 'x', transport: 'http', url: 'http://evil.example' }),
    ).toThrow();
    expect(() =>
      mcpAddArgs({ name: 'x', transport: 'stdio', command: ' ' }),
    ).toThrow();
  });
});

const cli = vi.hoisted(() => ({ stderr: '' as string | Error }));
vi.mock('../src/core/claude-auth', async (original) => ({
  ...(await original<typeof import('../src/core/claude-auth')>()),
  run: async () => {
    if (cli.stderr instanceof Error) throw cli.stderr;
    return { code: 1, stdout: '', stderr: cli.stderr };
  },
}));

it('MCP の名前の重複は定型文だけで知らせる', async () => {
  cli.stderr = 'MCP server test already exists private-value';
  await expect(
    addMcp(
      {},
      {
        name: 'test',
        transport: 'http',
        url: 'https://example.invalid',
        headers: ['X: private-value'],
      },
    ),
  ).rejects.toThrow(/^同じ名前の MCP サーバーがすでにあります$/);
});

it.each([
  new Error('spawn failed private-value'),
  'unknown error',
  'cannot connect to https://example.invalid/?key=1',
  'bad header private-value',
  'bad header sk-ant-abcdefghij.private',
  'cannot connect to https://example.invalid?key=1',
])('MCP 追加の失敗に、渡した値を含めない（%s）', async (stderr) => {
  cli.stderr = stderr;
  await expect(
    addMcp(
      {},
      {
        name: 'test',
        transport: 'http',
        url: 'https://example.invalid?key=1',
        headers: ['X: private-value', 'Y: sk-ant-abcdefghij.private'],
      },
    ),
  ).rejects.toThrow(/^MCP を追加できませんでした$/);
  expect(() =>
    mcpAddArgs({
      name: 'test',
      transport: 'stdio',
      command: 'test',
      env: ['private-value'],
    }),
  ).toThrow(/^環境変数は KEY=value の形にしてください$/);
});

it('MCP のコマンド引数だけが失敗理由に含まれても表示しない', async () => {
  cli.stderr = 'invalid argument private-value';
  await expect(
    addMcp(
      {},
      { name: 'test', transport: 'stdio', command: 'tool --key private-value' },
    ),
  ).rejects.toThrow(/^MCP を追加できませんでした$/);
});
