import os from 'node:os';
import type { McpAddRequest, McpServer, McpStatus } from '../shared/types';
import { redact } from './redact';
import {
  lastLine,
  run,
  startBrowserFlow,
  stripAnsi,
  type LoginHandlers,
  type LoginSession,
} from './claude-auth';

/**
 * MCP サーバーの管理。同梱の Claude Code の `claude mcp ...` をそのまま使う。
 * 設定は Claude Code のユーザー設定（~/.claude.json）に入るので、普段の Claude Code と共有される。
 * 分身のエージェントは Claude Code の設定を読み込むので（agent.ts）、ここでつないだ MCP をそのまま使える。
 * ヘッダーや環境変数（API キーなど）は Claude Code の設定に渡すだけで、twin は保存しない。
 */

type Env = Record<string, string | undefined>;

const NAME = /^[A-Za-z0-9_.-]{1,64}$/;

/** `claude mcp list` の 1 行（例: `sentry: https://mcp.sentry.dev/mcp (HTTP) - ✓ Connected`）を読む */
export function parseMcpList(output: string): McpServer[] {
  const servers: McpServer[] = [];
  for (const raw of stripAnsi(output).split('\n')) {
    const line = raw.trim();
    const m = /^(.+?): (.+) - (.+)$/.exec(line);
    if (!m) continue;
    const [, name, targetRaw, statusText] = m as unknown as [
      string,
      string,
      string,
      string,
    ];
    const transport = /\((HTTP|SSE|stdio|WebSocket)\)\s*$/i
      .exec(targetRaw)?.[1]
      ?.toLowerCase();
    servers.push({
      name,
      target: targetRaw.replace(/\s*\((HTTP|SSE|stdio|WebSocket)\)\s*$/i, ''),
      transport,
      status: classify(statusText),
      detail: statusText.replace(/^[✓✔×✗⚠⏸!]\s*/u, ''),
    });
  }
  return servers;
}

function classify(text: string): McpStatus {
  if (/connected/i.test(text) && !/fail|not/i.test(text)) return 'connected';
  if (/auth/i.test(text)) return 'needs_auth';
  if (/pending/i.test(text)) return 'pending';
  if (/fail|error|×|✗/i.test(text)) return 'failed';
  return 'unknown';
}

export async function listMcp(env: Env): Promise<McpServer[]> {
  // 接続の確認をするので時間がかかることがある
  const { code, stdout, stderr } = await run(
    ['mcp', 'list'],
    env,
    120_000,
    os.homedir(),
  );
  if (code !== 0)
    throw new Error(
      lastLine(stderr || stdout) || 'MCP の一覧を取れませんでした',
    );
  return parseMcpList(stdout);
}

/** `claude mcp add` の引数を組み立てる（ユーザー設定に入れる） */
export function mcpAddArgs(r: McpAddRequest): string[] {
  if (!NAME.test(r.name))
    throw new Error('名前は英数字と - _ . だけにしてください');
  const args = ['mcp', 'add', '--scope', 'user'];
  if (r.transport === 'stdio') {
    for (const e of r.env ?? []) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*=/.test(e))
        throw new Error('環境変数は KEY=value の形にしてください');
      args.push('-e', e);
    }
    const parts = (r.command ?? '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) throw new Error('コマンドを入力してください');
    args.push(r.name, '--', ...parts);
  } else {
    const url = new URL(r.url ?? '');
    if (
      url.protocol !== 'https:' &&
      !['localhost', '127.0.0.1'].includes(url.hostname)
    )
      throw new Error('URL は https にしてください');
    args.push('--transport', r.transport);
    for (const h of r.headers ?? []) {
      if (!/^[A-Za-z0-9-]+:\s*\S/.test(h))
        throw new Error('ヘッダーは Name: value の形にしてください');
      args.push('--header', h);
    }
    args.push(r.name, url.toString());
  }
  return args;
}

export async function addMcp(env: Env, r: McpAddRequest): Promise<void> {
  const { code, stdout, stderr } = await run(
    mcpAddArgs(r),
    env,
    30_000,
    os.homedir(),
  );
  if (code === 0) return;
  // 理由（すでにある、など）は出す。渡した値が混じっていたら、秘密かもしれないので理由ごと出さない
  const reason = lastLine(stderr || stdout);
  const values = [
    ...[...(r.headers ?? []), ...(r.env ?? [])].flatMap((e) =>
      e.replace(/^[^:=]*[:=]/, '').split(/\s+/),
    ),
    r.url ?? '',
    r.command ?? '',
  ].filter(Boolean);
  throw new Error(
    reason && !values.some((v) => reason.includes(v))
      ? redact(reason)
      : 'MCP を追加できませんでした',
  );
}

export async function removeMcp(env: Env, name: string): Promise<void> {
  if (!NAME.test(name)) throw new Error('名前が正しくありません');
  const { code, stdout, stderr } = await run(
    ['mcp', 'remove', name],
    env,
    30_000,
    os.homedir(),
  );
  if (code !== 0)
    throw new Error(lastLine(stderr || stdout) || 'MCP を削除できませんでした');
}

/** MCP サーバーへのログイン（OAuth）。ブラウザは Claude Code が開く */
export function loginMcp(
  env: Env,
  name: string,
  handlers: LoginHandlers,
): LoginSession {
  if (!NAME.test(name)) throw new Error('名前が正しくありません');
  return startBrowserFlow(
    ['mcp', 'login', name],
    env,
    handlers,
    undefined,
    10 * 60_000,
    os.homedir(),
  );
}
