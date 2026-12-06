import os from 'node:os';
import path from 'node:path';
import type { AuthCredentials } from '../shared/types';

/**
 * Finder から起動した Mac アプリは、シェルの PATH を引き継がない。
 * mise・Homebrew などでよく使われる場所を足した PATH を作る。
 */
export function augmentedPath(base: string | undefined = process.env.PATH): string {
  const home = os.homedir();
  const extra = [
    path.join(home, '.local/share/mise/shims'), // mise の shims（既定の場所）
    process.env.MISE_DATA_DIR ? path.join(process.env.MISE_DATA_DIR, 'shims') : undefined,
    path.join(home, '.local/bin'), // hop の install.sh などの既定
    '/opt/homebrew/bin', // Apple Silicon の Homebrew
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ].filter((p): p is string => Boolean(p));
  const parts = (base ?? '').split(path.delimiter).filter(Boolean);
  for (const p of extra) if (!parts.includes(p)) parts.push(p);
  return parts.join(path.delimiter);
}

/** 認証に関わる環境変数。モードに応じて付け直すので、まず全部外す */
const AUTH_ENV_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'];

/**
 * Agent SDK（が起動する Claude Code）に渡す環境変数を作る。
 *
 * - subscription: OAuth トークンが保存されていれば CLAUDE_CODE_OAUTH_TOKEN として渡す。
 *   無ければ何も渡さず、この Mac の Claude Code のログイン状態をそのまま使う。
 * - apiKey: ANTHROPIC_API_KEY として渡す。
 *
 * API キーは OAuth より優先されるため、subscription のときに API キーが
 * 環境に残っていると従量課金になってしまう。必ず外してから付け直す。
 */
export function buildAgentEnv(
  auth: AuthCredentials,
  base: NodeJS.ProcessEnv = process.env,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...base };
  for (const key of AUTH_ENV_KEYS) delete env[key];
  env.PATH = augmentedPath(base.PATH);
  env.CLAUDE_AGENT_SDK_CLIENT_APP = 'twin/0.0.1';
  if (auth.mode === 'subscription') {
    if (auth.oauthToken) env.CLAUDE_CODE_OAUTH_TOKEN = auth.oauthToken;
  } else {
    if (auth.apiKey) env.ANTHROPIC_API_KEY = auth.apiKey;
  }
  return env;
}
