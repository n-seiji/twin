import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyPrivateCaches,
  augmentedPath,
  stripOwnerCredentials,
} from './env';
import { OWNER_CREDENTIAL_PATHS } from './guard';

/**
 * エージェントが書いたコードを動かすコマンド（hooks.before_run と merge.verify）を、macOS のサンドボックス
 * （sandbox-exec）の中で動かす。テストや postinstall は、エージェントが書いたものを実行するので、
 * 本人の SSH 鍵やトークンに届かず、作業用のコピーの外に書けないようにする（仕様書 8.2）。
 * ネットワークは絞らない（依存の取得に要る）。
 */

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

const HOOK_TIMEOUT_MS = 15 * 60_000;

/** コマンドが動くかどうかの確かめに使う。プロファイルを適用できるかだけを見る */
const PROBE_COMMAND = '/usr/bin/true';
const PROBE_TIMEOUT_MS = 30_000;

/** 子に渡す環境変数の名前。ここに無いもの（DATABASE_URL、HTTPS_PROXY、GIT_CONFIG_PARAMETERS、npm_config__auth、TWIN_*）は渡さない */
const ENV_ALLOW =
  /^(?:PATH|HOME|USER|LOGNAME|SHELL|LANG|TERM|TZ|LC_[A-Z_]+|MISE_[A-Z0-9_]+|COREPACK_[A-Z0-9_]+|XDG_[A-Z_]+)$/;

/** sbpl の文字列にする。引用符とバックスラッシュを escape し、改行と NUL は断る（規則を書き足せてしまうため） */
function str(p: string): string {
  if (!path.isAbsolute(p) || /[\n\r\0]/.test(p))
    throw new Error(
      `サンドボックスの規則に使えないパスです: ${JSON.stringify(p)}`,
    );
  return `"${p.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

const subpath = (p: string) => `(subpath ${str(p)})`;

const inside = (child: string, parent: string) =>
  child === parent || child.startsWith(parent + path.sep);

export interface SandboxProfileOptions {
  /** コマンドを動かす場所。ここには書ける（.git を除く）。realpath 済みであること */
  cwd: string;
  /** この実行だけの一時の場所（TMPDIR とパッケージのキャッシュ）。realpath 済みであること */
  scratchDir: string;
  twinHome: string;
  credentialPaths: string[];
  /** pnpm が /tmp に作るロックの置き場の名前（pnpm-…-<uid>）に使う */
  uid: number;
  /** twin 自身のデバッグポート（TWIN_CDP_PORT）。ここへの接続は断る。環境変数は、呼び出し側が読んで渡す */
  blockedLocalPort?: number;
}

const PNPM_LOCK_DIRS = [
  'pnpm-dir-locks',
  'pnpm-modules-swaps',
  'pnpm-store-operation-locks',
  'pnpm-verify-deps-install-locks',
];

/** pnpm が TMPDIR に関わらず /tmp に作るロックの置き場（macOS の実体は /private/tmp） */
export const pnpmLockPaths = (uid: number): string[] =>
  PNPM_LOCK_DIRS.flatMap((d) => [
    `/private/tmp/${d}-${uid}`,
    `/tmp/${d}-${uid}`,
  ]);

/**
 * sbpl のプロファイル。最後に当たった規則が効くので、順序が意味を持つ:
 * 全部書けなくする → cwd と scratch を許す → 資格情報と TWIN_HOME を読めなくする →
 * cwd が TWIN_HOME の中なら読めるよう戻す → .git を書けなくする（戻したあとに置く）
 */
export function buildSandboxProfile(o: SandboxProfileOptions): string {
  // pnpm は TMPDIR に関わらず /private/tmp/pnpm-…-<uid>/ にロックを作る。許さないと pnpm が起動できない
  const pnpmLocks = PNPM_LOCK_DIRS.map((d) =>
    subpath(`/private/tmp/${d}-${o.uid}`),
  ).join(' ');
  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* ${subpath(o.cwd)} ${subpath(o.scratchDir)} (literal "/dev/null") (literal "/dev/dtracehelper") ${pnpmLocks})`,
    // 他の端末（本人が開いている画面）に書けると、入力欄に文字を流し込める
    '(deny file-write* (regex #"^/dev/ttys"))',
    // 起動したアプリ、Apple Events の送り先、設定、クリップボード、他のプロセスは、サンドボックスの外にある
    '(deny lsopen)',
    '(deny appleevent-send)',
    '(deny user-preference-write)',
    '(deny mach-lookup (global-name "com.apple.pasteboard.1"))',
    '(deny signal)',
    '(allow signal (target same-sandbox))',
    // ssh-agent、gpg-agent、1Password などは Unix ソケットで鍵を使わせる。ファイルを読めなくしても、ソケットに繋がれば署名できてしまう。
    // DNS の問い合わせ先（mDNSResponder）も Unix ソケットなので、そこだけ許す
    '(deny network-outbound (remote unix-socket))',
    '(allow network-outbound (literal "/private/var/run/mDNSResponder"))',
    ...[...o.credentialPaths, o.twinHome].map(
      (p) => `(deny file-read* ${subpath(p)})`,
    ),
  ];
  // localhost は IPv4 と IPv6 の両方に当たる（127.0.0.1 と書くと、プロファイルが通らない）
  if (o.blockedLocalPort)
    lines.push(
      `(deny network-outbound (remote tcp "localhost:${o.blockedLocalPort}"))`,
    );
  // verify のチェックアウトは TWIN_HOME の中にある。そこだけは読み書きできないと、確認が動かない
  if (inside(o.cwd, o.twinHome)) {
    // realpath や pnpm の --dir の正規化は、cwd の親を 1 つずつ stat する。親の中身は読めないまま、存在だけ見せる
    for (let d = o.cwd; d !== o.twinHome; d = path.dirname(d)) {
      if (d !== o.cwd)
        lines.push(`(allow file-read-metadata (literal ${str(d)}))`);
    }
    lines.push(
      `(allow file-read-metadata (literal ${str(o.twinHome)}))`,
      `(allow file-read* file-write* ${subpath(o.cwd)})`,
    );
  }
  // .git ファイルは git の行き先を決める。cwd の中でも書き換えさせない（ファイルでもディレクトリでも subpath が当たる）
  lines.push(`(deny file-write* ${subpath(path.join(o.cwd, '.git'))})`);
  return lines.join('\n');
}

export function buildSandboxedArgv(
  script: string,
  profile: string,
): { file: string; args: string[] } {
  return {
    file: SANDBOX_EXEC,
    args: ['-p', profile, '/bin/sh', '-c', script],
  };
}

/**
 * 許可した名前の変数だけを渡す（一覧に無い変数は、本人の資格情報や接続先を含みうる）。許可した名前でも、
 * 資格情報らしい名前は外す。一時の場所とキャッシュは scratch に向ける。extra は twin が足す値で、そのまま渡す
 */
export function buildSandboxedEnv(
  base: Record<string, string | undefined>,
  scratchDir: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  const env: Record<string, string | undefined> = Object.fromEntries(
    Object.entries(base).filter(([k]) => ENV_ALLOW.test(k)),
  );
  stripOwnerCredentials(env);
  env.TMPDIR = scratchDir;
  applyPrivateCaches(env, scratchDir);
  env.GIT_TERMINAL_PROMPT = '0';
  Object.assign(env, extra);
  return Object.fromEntries(
    Object.entries(env).filter(
      (e): e is [string, string] => e[1] !== undefined,
    ),
  );
}

export type SandboxSpawn = (
  file: string,
  args: string[],
  o: {
    cwd: string;
    env: Record<string, string>;
    timeout: number;
    signal?: AbortSignal;
  },
) => Promise<string>;

/** サンドボックスを起動できなかった。コマンドが失敗したのとは違い、コマンドはまだ動いていない */
export class SandboxUnavailableError extends Error {
  override name = 'SandboxUnavailableError';
}

export class SandboxAbortedError extends Error {
  override name = 'SandboxAbortedError';
}

const SANDBOX_UNAVAILABLE =
  'サンドボックス（/usr/bin/sandbox-exec）を使えないため、コマンドを動かしていません。サンドボックスの外では動かしません';

const MAX_OUTPUT = 16 * 1024 * 1024;

const describeDuration = (ms: number) =>
  ms >= 60_000 ? `${ms / 60_000} 分` : `${ms / 1000} 秒`;

/**
 * 子は自分のセッション（detached）で動かす。本人の端末を制御端末にさせず、背景に残したプロセスもグループごと止められる。
 * 終わったとき、時間切れ、中断のどれでも、グループ全体を SIGKILL する
 */
const spawnReal: SandboxSpawn = (file, args, o) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: o.cwd,
      env: o.env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const killGroup = () => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch (e) {
        // 全員が終わっている（ESRCH）。macOS は、終わって回収待ちだけのグループにも EPERM を返す
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== 'ESRCH' && code !== 'EPERM') throw e;
      }
    };
    let stdout = '';
    let stderr = '';
    let failure: string | undefined;
    let interrupted = false;
    const collect = (kind: 'out' | 'err') => (chunk: Buffer) => {
      if (kind === 'out') stdout += chunk;
      else stderr += chunk;
      if (stdout.length + stderr.length > MAX_OUTPUT && !failure) {
        failure = '出力が大きすぎるため、コマンドを止めました';
        killGroup();
      }
    };
    child.stdout.on('data', collect('out'));
    child.stderr.on('data', collect('err'));
    const timer = setTimeout(() => {
      failure = `${describeDuration(o.timeout)}の時間を超えたため、コマンドを止めました`;
      killGroup();
    }, o.timeout);
    const abort = () => {
      if (failure || child.exitCode !== null || child.signalCode !== null)
        return;
      clearTimeout(timer);
      interrupted = true;
      killGroup();
    };
    if (o.signal?.aborted) abort();
    else o.signal?.addEventListener('abort', abort, { once: true });
    const done = () => {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', abort);
    };
    // 背景に残したプロセスが出力の管を持ち続けると close が来ない。直接の子が終わった時点でグループを止める
    child.on('exit', killGroup);
    child.on('error', (error) => {
      done();
      reject(error);
    });
    child.on('close', (code, sig) => {
      done();
      // 中止より先にコマンド自体が終わっていたら、その終了結果を使う。
      if (interrupted && sig === 'SIGKILL')
        return reject(
          new SandboxAbortedError(
            'twin の実行が中断されたため、コマンドを止めました',
          ),
        );
      if (!failure && code === 0) return resolve(stdout);
      // merge.verify の失敗は、テストの結果が stdout に出るので、両方を残す
      reject(
        new Error(
          [
            stdout.trim(),
            (stderr || failure || `終了コード ${code ?? sig}`).trim(),
            stderr && failure ? failure : '',
          ]
            .filter(Boolean)
            .join('\n'),
        ),
      );
    });
  });

/** 存在しない末尾は、存在する親の realpath に付け直す（~/.aws が無い人でも、/var → /private/var は直す） */
function canonical(p: string): string {
  const rest: string[] = [];
  let cur = p;
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...rest);
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return p;
      rest.unshift(path.basename(cur));
      cur = parent;
    }
  }
}

/** TWIN_CDP_PORT が 0（空いている番号を割り当てる）のときは、番号が分からないので断れない */
function debugPort(value: string | undefined): number | undefined {
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : undefined;
}

export interface RunSandboxedOptions {
  twinHome: string;
  /** コマンドの環境に足す値（フックの git の設定など） */
  env?: Record<string, string>;
  /** 外す前の環境。既定は twin 自身の環境 */
  baseEnv?: Record<string, string | undefined>;
  credentialPaths?: string[];
  spawn?: SandboxSpawn;
  /** twin の実行の中断。中断したら、コマンドをプロセスごと止める */
  signal?: AbortSignal;
  /** コマンド 1 つあたりの制限時間。テストで短くするために差し替えられる */
  timeoutMs?: number;
}

export interface SandboxedStep {
  script: string;
  /** 失敗したときに、どの段階かを残す名前 */
  name?: string;
}

/**
 * script を cwd で、サンドボックスの中で動かして stdout を返す。サンドボックスを使えないときは失敗し、外では動かさない
 */
export async function runSandboxedScript(
  script: string,
  cwd: string,
  o: RunSandboxedOptions,
): Promise<string> {
  return runSandboxedScripts([{ script }], cwd, o);
}

/**
 * steps を順に、1 つの scratch を共有して動かし、最後の stdout を返す（依存の入れ直しの結果を、続く確認が使えるように）。
 * 1 つの sh にまとめない: どの段階が失敗したかを分けるため。scratch は呼び出しごとに作り、終わったら消す
 */
export async function runSandboxedScripts(
  steps: SandboxedStep[],
  cwd: string,
  o: RunSandboxedOptions,
): Promise<string> {
  const scratchDir = canonical(
    fs.mkdtempSync(path.join(os.tmpdir(), 'twin-sandbox-')),
  );
  try {
    const realCwd = canonical(cwd);
    const profile = buildSandboxProfile({
      cwd: realCwd,
      scratchDir,
      twinHome: canonical(o.twinHome),
      uid: process.getuid?.() ?? 0,
      blockedLocalPort: debugPort((o.baseEnv ?? process.env).TWIN_CDP_PORT),
      credentialPaths: [
        ...new Set(
          (o.credentialPaths ?? OWNER_CREDENTIAL_PATHS).map(canonical),
        ),
      ],
    });
    const base = o.baseEnv ?? process.env;
    const env = buildSandboxedEnv(
      { ...base, PATH: augmentedPath(base.PATH) },
      scratchDir,
      o.env,
    );
    const run = o.spawn ?? spawnReal;
    const timeout = o.timeoutMs ?? HOOK_TIMEOUT_MS;
    // コマンドの stderr は読まずに、サンドボックスを使えるかを先に確かめる。コマンドが何を出力しても、起動できない場合と取り違えない
    try {
      await run(SANDBOX_EXEC, ['-p', profile, PROBE_COMMAND], {
        cwd: realCwd,
        env,
        timeout: PROBE_TIMEOUT_MS,
        signal: o.signal,
      });
    } catch (error) {
      if (error instanceof SandboxAbortedError) throw error;
      throw new SandboxUnavailableError(
        `${SANDBOX_UNAVAILABLE}（${error instanceof Error ? error.message.trim() : String(error)}）`,
      );
    }
    let out = '';
    for (const { script, name } of steps) {
      const { file, args } = buildSandboxedArgv(script, profile);
      try {
        out = await run(file, args, {
          cwd: realCwd,
          env,
          timeout,
          signal: o.signal,
        });
      } catch (error) {
        if (!name || error instanceof SandboxAbortedError) throw error;
        throw new Error(
          `${name} が失敗しました: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return out;
  } finally {
    fs.rmSync(scratchDir, { recursive: true, force: true });
  }
}
