import { describe, expect, it } from 'vitest';
import { mcpAddArgs, parseMcpList } from '../src/core/mcp';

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
