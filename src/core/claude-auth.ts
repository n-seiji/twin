import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { ClaudeLoginStatus } from '../shared/types';

/**
 * Claude のサブスクリプションへのログイン。
 *
 * Agent SDK に同梱されている Claude Code の `claude auth login` をそのまま使う。
 * - ブラウザが開き、ログインすると localhost への戻りで自動的に完了する
 * - ブラウザが別の端末などで戻れないときは、画面に出るコードを標準入力に渡す
 * ログイン情報は Claude Code が保存する（macOS ではキーチェーン）。twin はトークンを持たない。
 * そのため、この Mac の Claude Code とログインを共有する。
 */

/** Agent SDK が使うのと同じ、同梱の Claude Code の実行ファイル */
export function claudeBinaryPath(): string {
  // core は CJS にビルドされ import.meta.url が無いので、そのときは CJS の require を使う
  const resolver =
    typeof require === 'function' ? require : createRequire(import.meta.url);
  const base = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
  for (const name of [base, `${base}-musl`]) {
    try {
      return outsideAsar(resolver.resolve(`${name}/claude`));
    } catch {
      // 次の候補へ
    }
  }
  throw new Error(
    `同梱の Claude Code が見つかりません（${process.platform}-${process.arch}）`,
  );
}

/**
 * 配ったアプリでは node_modules が app.asar に入っている。実行ファイルは asar の中からは起動できないので、
 * パッケージ時に app.asar.unpacked へ出してある（forge.config.mts の asar.unpack）。そちらを指す。
 */
export function outsideAsar(file: string): string {
  return file.replace(
    `${path.sep}app.asar${path.sep}`,
    `${path.sep}app.asar.unpacked${path.sep}`,
  );
}

/** ターミナル用の装飾（色、リンク）を取り除く */
export function stripAnsi(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex -- ESC は意図して照合する
      .replace(/\u001b\]8;[^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '') // OSC 8 のリンク
      // eslint-disable-next-line no-control-regex -- ESC は意図して照合する
      .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
  );
}

/** `claude auth login` の出力から、ブラウザで開くログインの URL を取り出す */
export function extractLoginUrl(output: string): string | undefined {
  const match = /https:\/\/[^\s"'<>]+\/oauth\/authorize\?[^\s"'<>]+/.exec(
    stripAnsi(output),
  );
  return match?.[0];
}

/** `claude auth status --json` の出力を読む。知らない形でも落ちない */
export function parseAuthStatus(output: string): ClaudeLoginStatus {
  try {
    const raw = JSON.parse(output) as Record<string, unknown>;
    const str = (key: string): string | undefined =>
      typeof raw[key] === 'string' ? (raw[key] as string) : undefined;
    return {
      loggedIn: raw.loggedIn === true,
      method: str('authMethod'),
      email: str('email'),
      organization: str('orgName') ?? str('organizationName'),
      subscription: str('subscriptionType'),
      expiresAt: str('loginExpiresAt'),
    };
  } catch {
    return { loggedIn: false, error: '状態を読み取れませんでした' };
  }
}

type Env = Record<string, string | undefined>;

export function run(
  args: string[],
  env: Env,
  timeoutMs = 30_000,
  cwd?: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(claudeBinaryPath(), args, {
      env,
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

export async function getLoginStatus(env: Env): Promise<ClaudeLoginStatus> {
  try {
    const { stdout, stderr } = await run(['auth', 'status', '--json'], env);
    const status = parseAuthStatus(stdout.trim());
    if (status.error && stderr.trim()) status.error = lastLine(stderr);
    return status;
  } catch (error) {
    return {
      loggedIn: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function logout(env: Env): Promise<void> {
  const { code, stdout, stderr } = await run(['auth', 'logout'], env);
  if (code !== 0)
    throw new Error(lastLine(stderr || stdout) || `logout exited with ${code}`);
}

export function lastLine(text: string): string {
  const lines = stripAnsi(text)
    .replace(/Paste code here if prompted >/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.at(-1) ?? '';
}

export interface LoginHandlers {
  /** ログインの URL が分かったとき（ブラウザが開かなかったときの予備） */
  onUrl(url: string): void;
}

export interface LoginSession {
  /** ブラウザに表示されたコードを渡す（自動で戻れなかったとき） */
  submitCode(code: string): void;
  cancel(): void;
  /** 成功で resolve、失敗・中止で reject */
  done: Promise<void>;
}

/** ログインを始める。ブラウザは Claude Code が開く */
export function startLogin(
  env: Env,
  handlers: LoginHandlers,
  timeoutMs = 10 * 60_000,
): LoginSession {
  return startBrowserFlow(
    ['auth', 'login', '--claudeai'],
    env,
    handlers,
    extractLoginUrl,
    timeoutMs,
  );
}

/** 出力の最初の https の URL（MCP の認可のページなど、形が決まっていないもの） */
export function extractAnyUrl(output: string): string | undefined {
  return /https:\/\/[^\s"'<>]+/.exec(stripAnsi(output))?.[0];
}

/**
 * ブラウザでの認可を伴う Claude Code のコマンドを動かす（`auth login`、`mcp login`）。
 * URL が出たら知らせ、標準入力でコード（またはリダイレクト先の URL）を受け付ける。
 */
export function startBrowserFlow(
  args: string[],
  env: Env,
  handlers: LoginHandlers,
  findUrl: (output: string) => string | undefined = extractAnyUrl,
  timeoutMs = 10 * 60_000,
  cwd?: string,
): LoginSession {
  const child: ChildProcessWithoutNullStreams = spawn(
    claudeBinaryPath(),
    args,
    {
      env,
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  let output = '';
  let urlSent = false;
  let cancelled = false;
  const onData = (d: Buffer): void => {
    output += d.toString();
    if (!urlSent) {
      const url = findUrl(output);
      if (url) {
        urlSent = true;
        handlers.onUrl(url);
      }
    }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);

  const done = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cancelled = true;
      child.kill();
    }, timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else if (cancelled) reject(new Error('ログインを中止しました'));
      else
        reject(
          new Error(lastLine(output) || `ログインに失敗しました（${code}）`),
        );
    });
  });

  return {
    submitCode(code: string) {
      child.stdin.write(`${code.trim()}\n`);
    },
    cancel() {
      cancelled = true;
      child.kill();
    },
    done,
  };
}
