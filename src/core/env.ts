import os from 'node:os';
import path from 'node:path';
import type { AuthCredentials } from '../shared/types';

/**
 * Finder から起動した Mac アプリは、シェルの PATH を引き継がない。
 * mise・Homebrew などでよく使われる場所を足した PATH を作る。
 */
export function augmentedPath(
  base: string | undefined = process.env.PATH,
): string {
  const home = os.homedir();
  const extra = [
    path.join(home, '.local/share/mise/shims'), // mise の shims（既定の場所）
    process.env.MISE_DATA_DIR
      ? path.join(process.env.MISE_DATA_DIR, 'shims')
      : undefined,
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
const AUTH_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
];

/** 本物のエージェントを動かすテスト（test/live）の起動条件。分身に渡すと、分身が走らせたテストから分身が入れ子で動く */
const LIVE_TEST_ENV_KEYS = ['TWIN_E2E', 'TWIN_LIVE'];

/** twin 自身のユーザーデータとデバッグポート。twin のリポジトリで「動くことを確かめて」と頼まれたエージェントが開発用アプリを起動しても、本物のデータとポートには触れさせない */
const TWIN_APP_ENV_KEYS = ['TWIN_HOME', 'TWIN_CDP_PORT'];

/**
 * Agent SDK（が起動する Claude Code）に渡す環境変数を作る。
 *
 * - subscription: 何も渡さず、Claude Code に保存されたログイン（アプリの「Claude でログイン」、
 *   またはこの Mac の Claude Code でのログイン）を使う。
 * - apiKey: ANTHROPIC_API_KEY として渡す。
 *
 * API キーやトークンの環境変数は保存されたログインより優先されるため、subscription のときに API キーが
 * 環境に残っていると従量課金になってしまう。必ず外してから付け直す。
 */
export function buildAgentEnv(
  auth: AuthCredentials,
  base: NodeJS.ProcessEnv = process.env,
  extra: { ghToken?: string; runDir?: string } = {},
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...base };
  for (const key of AUTH_ENV_KEYS) delete env[key];
  for (const key of [...LIVE_TEST_ENV_KEYS, ...TWIN_APP_ENV_KEYS])
    delete env[key];
  env.PATH = augmentedPath(base.PATH);
  env.CLAUDE_AGENT_SDK_CLIENT_APP = 'twin/0.0.1';
  if (auth.mode === 'apiKey' && auth.apiKey)
    env.ANTHROPIC_API_KEY = auth.apiKey;
  // サンドボックスの中の gh は macOS のキーチェーンを読めず、認証できない。本体が取ったトークンを渡す
  if (extra.ghToken) env.GH_TOKEN = extra.ghToken;
  const dir = extra.runDir;
  if (dir) {
    // 共有のキャッシュは、エージェントに書かせない（毒を入れると、本体が後で動かす pnpm install が実行してしまう）。
    // 書き込みは、この実行だけの場所に向ける。共有のものは読める（取得済みのものは使えず、pnpm は取り直す）。
    // pnpm 11 以降は pnpm_config_ を、それ以前は npm_config_ を読むので、両方を渡す
    env.npm_config_store_dir = env.pnpm_config_store_dir = path.join(
      dir,
      'pnpm-store',
    );
    env.npm_config_cache = path.join(dir, 'npm-cache');
    env.pnpm_config_cache_dir = path.join(dir, 'pnpm-cache');
    env.XDG_CACHE_HOME = path.join(dir, 'cache');
    env.XDG_STATE_HOME = path.join(dir, 'state');
    // gh は起動時に ~/.config/gh/hosts.yml を読む。サンドボックスはそこを読ませないので、
    // 設定の場所を書ける場所に向ける（認証は GH_TOKEN で足りる）
    env.GH_CONFIG_DIR = path.join(dir, 'gh');
  }
  return env;
}
