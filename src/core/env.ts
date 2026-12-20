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

/** origin が SSH でも、HTTPS で GH_TOKEN を使って押させる設定（環境変数で渡し、リポジトリの config には書かない） */
const APP_GIT_CONFIG: [string, string][] = [
  ['url.https://github.com/.insteadOf', 'ssh://git@github.com/'],
  ['url.https://github.com/.insteadOf', 'git@github.com:'],
  // 空の値は、システムの設定にある osxkeychain などの helper を外す
  ['credential.helper', ''],
  // github.com にだけ答える。全体の helper にすると、どのホストにも App のトークンを返す
  [
    'credential.https://github.com.helper',
    '!f() { echo username=x-access-token; echo "password=$GH_TOKEN"; }; f',
  ],
];

/** 本人の資格情報らしい名前の環境変数。一覧では、HOMEBREW_GITHUB_API_TOKEN や NPM_TOKEN のような名前を数えきれない */
const CREDENTIAL_ENV_NAME =
  /^(?:GH|GITHUB)_|(?:TOKEN|PAT|SECRET|PASSWORD|PASSWD|CREDENTIALS?|_KEY)$/i;

/** 本人の資格情報（SSH エージェント、askpass、トークンらしい環境変数）に、エージェントのシェルが届かないようにする */
export function stripOwnerCredentials(
  env: Record<string, string | undefined>,
): void {
  for (const key of ['SSH_AUTH_SOCK', 'GIT_ASKPASS', 'SSH_ASKPASS'])
    delete env[key];
  for (const key of Object.keys(env))
    if (CREDENTIAL_ENV_NAME.test(key)) delete env[key];
}

/** App のトークンで押すための git の設定。GH_TOKEN は、取り除いたあとに付け直す */
function applyAppGit(
  env: Record<string, string | undefined>,
  token: string,
): void {
  env.GH_TOKEN = token;
  env.GIT_TERMINAL_PROMPT = '0';
  // 既にある GIT_CONFIG_* は消さず、後ろに足す
  const start = Number(env.GIT_CONFIG_COUNT) || 0;
  APP_GIT_CONFIG.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${start + i}`] = key;
    env[`GIT_CONFIG_VALUE_${start + i}`] = value;
  });
  env.GIT_CONFIG_COUNT = String(start + APP_GIT_CONFIG.length);
}

/** 実行ごとのディレクトリの中の、その実行だけの一時ディレクトリ（TMPDIR） */
export const agentTmpDir = (runDir: string): string => path.join(runDir, 'tmp');

/**
 * 共有のキャッシュは、コマンドに書かせない（毒を入れると、本体が後で動かす pnpm install が実行してしまう）。
 * 書き込みは、この実行だけの場所に向ける。共有のものは読める（取得済みのものは使えず、pnpm は取り直す）。
 * pnpm 11 以降は pnpm_config_ を、それ以前は npm_config_ を読むので、両方を渡す
 */
export function applyPrivateCaches(
  env: Record<string, string | undefined>,
  dir: string,
): void {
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
  extra: { ghToken?: string; runDir?: string; appIdentity?: boolean } = {},
): Record<string, string | undefined> {
  if (extra.appIdentity && !extra.ghToken)
    throw new Error(
      'App のトークンがありません。本人の GH_TOKEN を残さないため、エージェントを動かしません',
    );
  const env: Record<string, string | undefined> = { ...base };
  // Claude の認証（下の AUTH_ENV_KEYS と apiKey）は、外したあとに付け直すので、ここで外してよい
  if (extra.appIdentity) stripOwnerCredentials(env);
  for (const key of AUTH_ENV_KEYS) delete env[key];
  for (const key of [...LIVE_TEST_ENV_KEYS, ...TWIN_APP_ENV_KEYS])
    delete env[key];
  env.PATH = augmentedPath(base.PATH);
  env.CLAUDE_AGENT_SDK_CLIENT_APP = 'twin/0.0.1';
  if (auth.mode === 'apiKey' && auth.apiKey)
    env.ANTHROPIC_API_KEY = auth.apiKey;
  // サンドボックスの中の gh は macOS のキーチェーンを読めず、認証できない。本体が取ったトークンを渡す
  // App が無いときも同じ形で渡す: サンドボックスは ~/.ssh を読ませないので、origin が SSH だと push できない
  if (extra.ghToken) applyAppGit(env, extra.ghToken);
  if (extra.runDir) {
    applyPrivateCaches(env, extra.runDir);
    // 共有の os.tmpdir() には書かせない（同時に動くほかの実行の gh の設定やパッケージの置き場も、そこにあるため）。
    // Claude Code 自身の一時ファイルも同じ場所へ
    env.TMPDIR = env.CLAUDE_CODE_TMPDIR = agentTmpDir(extra.runDir);
  }
  return env;
}
