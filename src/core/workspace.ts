import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { augmentedPath } from './env';

/**
 * ワークスペース（仕様書 8 章）。ghq の root clone から hop で worktree を作る。
 * 作業は worktree の中だけで行い、root clone では作業しない。
 */

export type Exec = (
  cmd: string,
  args: string[],
  opts: { cwd?: string },
) => Promise<string>;

export const execTool: Exec = (cmd, args, opts) =>
  new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      {
        cwd: opts.cwd,
        env: { ...process.env, PATH: augmentedPath(process.env.PATH) },
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error)
          reject(
            new Error(
              `${cmd} ${args.join(' ')}: ${(stderr || error.message).trim()}`,
            ),
          );
        else resolve(stdout);
      },
    );
  });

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
   * ブランチの worktree を用意して絶対パスを返す。
   * hop は既にあればそのパスを返す。標準出力が空なら失敗とする。
   */
  async ensure(
    repo: string,
    branch: string,
    baseBranch: string,
  ): Promise<string> {
    const root = await this.rootClone(repo);
    await this.exec('git', ['fetch', 'origin', baseBranch], {
      cwd: root,
    }).catch(() => undefined);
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
}
