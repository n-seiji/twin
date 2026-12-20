import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { augmentedPath } from './env';

/**
 * ワークスペース（仕様書 8 章）。ghq の root clone から hop で worktree を作る。
 * 作業は worktree の中だけで行い、root clone では作業しない。
 */

export type Exec = (
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: Record<string, string>; timeoutMs?: number },
) => Promise<string>;

const childEnv = (extra: Record<string, string> | undefined) => ({
  ...process.env,
  PATH: augmentedPath(process.env.PATH),
  ...extra,
});

export const execTool: Exec = (cmd, args, opts) =>
  new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      {
        cwd: opts.cwd,
        env: childEnv(opts.env),
        maxBuffer: 16 * 1024 * 1024,
        ...(opts.timeoutMs ? { timeout: opts.timeoutMs } : {}),
      },
      (error, stdout, stderr) => {
        if (error)
          reject(
            new Error(
              `${cmd} ${args.join(' ')}: ${(stderr || error.message).trim()}${error.killed ? '（時間切れ）' : ''}`,
            ),
          );
        else resolve(stdout);
      },
    );
  });

/** 上限を超える出力のコマンド向けに、stderr のうち残す末尾の大きさ。エラーの原因は末尾にある */
const STDERR_TAIL_BYTES = 64 * 1024;

export type ExecCapped = (
  cmd: string,
  args: string[],
  opts: {
    cwd?: string;
    env?: Record<string, string>;
    timeoutMs?: number;
    /** stdout をここまで読んだら、コマンドを止める */
    maxBytes: number;
  },
) => Promise<{ stdout: string; truncated: boolean }>;

/**
 * execTool と同じ起動（引数の配列、シェルなし、同じ env と cwd）で、stdout を流しながら読む。
 * execFile の maxBuffer は超えるとエラーにするので、大きな出力を「途中まで」として扱えない。
 * 上限、時間切れ、エラーのどれでも子プロセスを止める。上限で止めたときは、途中で切れた最後の行を落とす
 */
export const execToolCapped: ExecCapped = (cmd, args, opts) =>
  new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: childEnv(opts.env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    let size = 0;
    let capped = false;
    let timedOut = false;
    let stderr = Buffer.alloc(0);
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill('SIGKILL');
        }, opts.timeoutMs)
      : undefined;
    const fail = (message: string) => {
      clearTimeout(timer);
      child.kill('SIGKILL');
      reject(new Error(`${cmd} ${args.join(' ')}: ${message}`));
    };
    child.stdout.on('data', (chunk: Buffer) => {
      if (capped) return;
      const room = opts.maxBytes - size;
      if (chunk.length > room) {
        out.push(chunk.subarray(0, room));
        size += room;
        capped = true;
        child.kill('SIGKILL');
        return;
      }
      out.push(chunk);
      size += chunk.length;
    });
    // 読まないと子が詰まるので読み捨てつつ、末尾だけ残す
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = Buffer.concat([stderr, chunk]).subarray(-STDERR_TAIL_BYTES);
    });
    child.on('error', (error) => fail(error.message));
    child.on('close', (code) => {
      clearTimeout(timer);
      const all = Buffer.concat(out);
      if (capped) {
        const lastNewline = all.lastIndexOf(0x0a);
        resolve({
          stdout: all.subarray(0, lastNewline + 1).toString('utf8'),
          truncated: true,
        });
      } else if (timedOut) fail('（時間切れ）');
      else if (code !== 0)
        fail(stderr.toString('utf8').trim() || `終了コード ${String(code)}`);
      else resolve({ stdout: all.toString('utf8'), truncated: false });
    });
  });

/**
 * 作業用のコピーの git が、どこを指すべきか。エージェントが書き換えられない情報（ghq の root clone と worktree の名前）から決める。
 * 作業用のコピーの `.git` ファイル、worktree の設定、共通の設定は、エージェントが書き換えうるので、そこから辿らない
 */
export interface GitTrust {
  workspace: string;
  root: string;
  /** root clone の .git（コミットや参照が書かれる共通ディレクトリ） */
  commonDir: string;
  /** `<commonDir>/worktrees/<名前>`。名前は作業用のコピーのフォルダ名（git が重複で番号を足した名前は、不一致として断る） */
  gitDir: string;
}

export function resolveGitTrust(root: string, workspace: string): GitTrust {
  const realRoot = fs.realpathSync(root);
  const commonDir = path.join(realRoot, '.git');
  if (!fs.statSync(commonDir).isDirectory())
    throw new Error(`${root} は通常の git のリポジトリではありません`);
  return {
    workspace,
    root: realRoot,
    commonDir,
    gitDir: path.join(commonDir, 'worktrees', path.basename(workspace)),
  };
}

/** 作業用のコピーの `.git` ファイルが、想定の場所を指しているか。違えば、この作業用のコピーでは何も動かさない */
export function assertWorkspaceGit(t: GitTrust): void {
  const dotGit = path.join(t.workspace, '.git');
  let pointed: string | undefined;
  try {
    if (fs.lstatSync(dotGit).isFile())
      pointed = /^gitdir:\s*(.+?)\s*$/m.exec(
        fs.readFileSync(dotGit, 'utf8'),
      )?.[1];
  } catch {
    // 無い、読めない: 下で断る
  }
  const resolved = pointed && path.resolve(t.workspace, pointed);
  if (resolved !== t.gitDir)
    throw new Error(
      `作業用のコピーの .git が想定の場所（${t.gitDir}）を指していないので、git を動かしません（${resolved ?? '.git ファイルが読めません'}）。作業用のコピーを確かめてください`,
    );
}

/**
 * リポジトリの設定が動かす外部のプログラムを止める。ネットワークの認証（credential.helper、core.sshCommand）は
 * 本人の設定（システム、ユーザー）に頼るので空にしない。リポジトリ側の config は、サンドボックスがエージェントに書かせない
 */
const SAFE_CONFIG = [
  'core.fsmonitor=false',
  'core.hooksPath=/dev/null',
  'core.pager=cat',
  'protocol.ext.allow=never',
  'submodule.recurse=false',
];

export type Git = (
  args: string[],
  opts?: { timeoutMs?: number },
) => Promise<string>;

export interface Gits {
  trust: GitTrust;
  /** 作業用のコピーの中の git（status、HEAD、差分）。.git の指す先を毎回確かめる */
  ticket: Git;
  /** ticket と同じ git を、stdout の上限つきで動かす。上限で止めたら truncated */
  ticketCapped: (
    args: string[],
    opts: { timeoutMs?: number; maxBytes: number },
  ) => Promise<{ stdout: string; truncated: boolean }>;
  /** root clone での git（fetch、ls-remote、worktree、参照）。作業用のコピーのファイルを読まない */
  root: Git;
  assertWorkspace: () => void;
  /** 作業用のコピーで動かすフック（シェル）の中の git も、同じ安全な設定で動くようにする環境変数（.git の指す先を確かめてから渡す） */
  hookEnv: () => Record<string, string>;
}

const SAFE_ARGS = SAFE_CONFIG.flatMap((c) => ['-c', c]);
const GIT_ENV = { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };

const runGit = (
  exec: Exec,
  args: string[],
  cwd: string,
  env: Record<string, string>,
  timeoutMs?: number,
): Promise<string> =>
  exec('git', [...SAFE_ARGS, ...args], {
    cwd,
    env: { ...env, ...GIT_ENV },
    timeoutMs,
  });

/** 分身の本体が作業用のコピーで動かす git は、すべてここを通す */
export function gitsFor(
  exec: Exec,
  t: GitTrust,
  execCapped: ExecCapped = execToolCapped,
): Gits {
  const run = (
    args: string[],
    cwd: string,
    env: Record<string, string>,
    timeoutMs?: number,
  ) => runGit(exec, args, cwd, env, timeoutMs);
  return {
    trust: t,
    ticket: async (args, opts) => {
      assertWorkspaceGit(t);
      return run(
        args,
        t.workspace,
        {
          GIT_DIR: t.gitDir,
          GIT_COMMON_DIR: t.commonDir,
          GIT_WORK_TREE: t.workspace,
        },
        opts?.timeoutMs,
      );
    },
    ticketCapped: async (args, opts) => {
      assertWorkspaceGit(t);
      return execCapped('git', [...SAFE_ARGS, ...args], {
        cwd: t.workspace,
        env: {
          ...GIT_ENV,
          GIT_DIR: t.gitDir,
          GIT_COMMON_DIR: t.commonDir,
          GIT_WORK_TREE: t.workspace,
        },
        ...opts,
      });
    },
    root: (args) =>
      run(args, t.root, { GIT_DIR: t.commonDir, GIT_WORK_TREE: t.root }),
    assertWorkspace: () => assertWorkspaceGit(t),
    hookEnv: () => {
      assertWorkspaceGit(t);
      // GIT_DIR などは渡さない。固定すると、フックの中の git clone や git -C（mise、asdf、git の依存）が壊れる
      return {
        GIT_CONFIG_COUNT: String(SAFE_CONFIG.length),
        ...Object.fromEntries(
          SAFE_CONFIG.flatMap((c, i) => {
            const eq = c.indexOf('=');
            return [
              [`GIT_CONFIG_KEY_${i}`, c.slice(0, eq)],
              [`GIT_CONFIG_VALUE_${i}`, c.slice(eq + 1)],
            ];
          }),
        ),
      };
    },
  };
}

export class Workspaces {
  constructor(private readonly exec: Exec = execTool) {}

  /** root clone の場所。無ければ ghq get する */
  async rootClone(repo: string): Promise<string> {
    const find = async () =>
      (await this.exec('ghq', ['list', '-p', '-e', `github.com/${repo}`], {}))
        .split('\n')
        .map((l) => l.trim())
        .find(Boolean);
    let root = await find();
    if (!root) {
      await this.exec('ghq', ['get', repo], {});
      root = await find();
    }
    if (!root) throw new Error(`ghq で ${repo} を見つけられませんでした`);
    return root;
  }

  /**
   * 作業ブランチの worktree が既にあれば、root clone と worktree のパス。無ければ undefined。
   * ensure と違い、何も作らない（clone も、worktree も、ブランチも）。読むだけの画面のための問い合わせ
   */
  async findWorkspace(
    repo: string,
    branch: string,
  ): Promise<{ root: string; workspace: string } | undefined> {
    const root = (
      await this.exec('ghq', ['list', '-p', '-e', `github.com/${repo}`], {})
    )
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean);
    if (!root) return undefined;
    const listing = await runGit(
      this.exec,
      ['worktree', 'list', '--porcelain'],
      root,
      { GIT_DIR: path.join(root, '.git'), GIT_WORK_TREE: root },
    );
    const block = listing
      .split('\n\n')
      .find((b) => b.split('\n').includes(`branch refs/heads/${branch}`));
    const workspace = block
      ?.split('\n')
      .find((l) => l.startsWith('worktree '))
      ?.slice('worktree '.length);
    return workspace && fs.existsSync(workspace)
      ? { root, workspace }
      : undefined;
  }

  /**
   * ブランチの worktree を用意して絶対パスを返す。
   * hop は既にあればそのパスを返す。標準出力が空なら失敗とする。
   */
  async ensure(
    repo: string,
    branch: string,
    baseBranch: string,
    log?: (text: string) => void,
  ): Promise<string> {
    const root = await this.rootClone(repo);
    await runGit(this.exec, ['fetch', 'origin', baseBranch], root, {
      GIT_DIR: path.join(root, '.git'),
      GIT_WORK_TREE: root,
    }).catch((error: unknown) =>
      log?.(`fetch できませんでした: ${String(error)}`),
    );
    // `command hop` は hop のシェル関数（cd する）を避け、実行ファイルを直接呼ぶ。ここでは関数が無いので hop を直接呼ぶ
    const out = await this.exec('hop', [branch, '--create'], { cwd: root });
    const workspace = out
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .at(-1);
    if (!workspace || !fs.existsSync(workspace)) {
      throw new Error(`hop が worktree のパスを返しませんでした（${branch}）`);
    }
    return workspace;
  }

  /**
   * 作業用のコピーで使う git の行き先（root clone と worktree の名前から決める。作業用のコピーの .git からは辿らない）。
   * 作業ブランチの参照の置き場は、packed-refs にまとめられると無くなる。サンドボックスは、その参照のファイルだけを許すので、
   * 親のディレクトリは本体が先に作っておく（エージェントには、refs/heads を作る権限を渡さない）
   */
  async gitTrust(
    repo: string,
    workspace: string,
    branch: string,
  ): Promise<GitTrust> {
    const trust = resolveGitTrust(await this.rootClone(repo), workspace);
    for (const dir of ['refs/heads', 'logs/refs/heads'])
      fs.mkdirSync(path.dirname(path.join(trust.commonDir, dir, branch)), {
        recursive: true,
      });
    return trust;
  }
}
