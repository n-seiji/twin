import type { TicketDiffResult } from '../shared/ticket-diff';
import { parseUnifiedDiff } from './diff-parse';
import {
  reconcileReviewGroups,
  type StoredReviewGroups,
} from './review-groups';
import {
  assertWorkspaceGit,
  gitsFor,
  resolveGitTrust,
  type Exec,
  type ExecCapped,
  type Workspaces,
} from './workspace';

/** git の空の木（どのリポジトリにも、オブジェクトが無くても通じる）。--attr-source にこれを渡すと、どの .gitattributes も読まれない */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
/** --attr-source を持つ最初の git */
const MIN_GIT: readonly [number, number] = [2, 40];

/** git の出力をここまで読んだら止める（この先は truncated）。パースしたあとの大きさの上限（diff-parse.ts）とは別に、読み込みのメモリを守る */
export const DIFF_MAX_BYTES = 16 * 1024 * 1024;
/** 差分の計算に git へ許す時間 */
export const DIFF_TIMEOUT_MS = 30_000;
/** git のエラーは、先頭がコマンドの行で、原因は末尾にあるので、末尾を残す */
const ERROR_MESSAGE_CHARS = 500;

/**
 * ブランチ名として安全な形。先頭が - だと git の旗として読まれ、空白や改行や : や .. は参照の指定を変える。
 * 値はプログラムの状態（設定とチケットの番号）から来るが、git に渡す前に、境界でもう一度確かめる
 */
const SAFE_REF = /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/;
const isSafeRef = (v: string): boolean =>
  SAFE_REF.test(v) &&
  !v.includes('..') &&
  !v.includes('//') &&
  !v.endsWith('/');

/**
 * git diff の引数（ベースとの merge base から作業ブランチの先頭まで = PR が見せる三点の差分）。
 * - --no-ext-diff / --no-textconv: 本人の diff.external や textconv の設定が、unified diff でない出力を作るのを止める
 * - --src-prefix / --dst-prefix: diff.noprefix や mnemonicPrefix の設定で、パスの接頭辞が変わるのを止める
 * - --attr-source=<空の木>: 作業用のコピーの .gitattributes（未コミットも含む。エージェントが書ける）が `-diff` や `diff=...` で、差分をバイナリ扱いにして本人から隠すのを止める
 * - -M: diff.renames の設定に関わらず、名前の変更を見つける
 * - 作業ブランチは、先に解決したコミットで指す（差分と head が、間にコミットが入っても食い違わない）。ベースの参照は refs/ から書く。--- の後ろには何も置かない（参照がパスとして読まれない）
 */
function diffArgs(baseBranch: string, head: string): string[] {
  return [
    '-c',
    'core.quotePath=false',
    `--attr-source=${EMPTY_TREE}`,
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '-M',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '--unified=3',
    `refs/remotes/origin/${baseBranch}...${head}`,
    '--',
  ];
}

const failure = (
  kind:
    | 'no_worktree'
    | 'no_changes'
    | 'invalid_ref'
    | 'git_failed'
    | 'git_too_old',
  message: string,
): TicketDiffResult => ({
  ok: false,
  error: { kind, message: message.slice(-ERROR_MESSAGE_CHARS) },
});

/** 旗を知らない古い git に旗を渡すと、エラーか無視のどちらかになる。無視されると .gitattributes が効いてしまうので、先に版を確かめる */
async function assertGitVersion(exec: Exec): Promise<string | undefined> {
  const out = await exec('git', ['--version'], {});
  const m = /git version (\d+)\.(\d+)/.exec(out);
  const ok =
    m !== null &&
    (Number(m[1]) > MIN_GIT[0] ||
      (Number(m[1]) === MIN_GIT[0] && Number(m[2]) >= MIN_GIT[1]));
  return ok
    ? undefined
    : `git ${MIN_GIT.join('.')} 以上が必要です（${out.trim()}）`;
}

export interface TicketDiffInput {
  workspaces: Pick<Workspaces, 'findWorkspace'>;
  exec: Exec;
  /** 差分の読み取り。省けば本物の git を動かす */
  execCapped?: ExecCapped;
  repo: string;
  /** 作業ブランチ（branchName で決めたもの） */
  branch: string;
  /** 設定のベースブランチ */
  baseBranch: string;
  /** ⑤ のレビュアーが書いたグループと、そのレビューが見たコミット。head が今の先頭と同じときだけ、実際の差分に突き合わせて使う */
  stored?: StoredReviewGroups;
  timeoutMs?: number;
}

/**
 * チケットの作業ブランチの変更を、ベースブランチとの merge base から、構造化した差分にして返す。
 * 失敗は例外にせず、種類つきのエラーとして返す。何も書き換えない（読むだけの git）
 */
export async function computeTicketDiff(
  i: TicketDiffInput,
): Promise<TicketDiffResult> {
  if (!isSafeRef(i.branch) || !isSafeRef(i.baseBranch))
    return failure(
      'invalid_ref',
      'ブランチ名の形が安全でないので、差分を計算しません',
    );
  try {
    const tooOld = await assertGitVersion(i.exec);
    if (tooOld) return failure('git_too_old', tooOld);
    const found = await i.workspaces.findWorkspace(i.repo, i.branch);
    if (!found)
      return failure('no_worktree', '作業用のコピー（worktree）がありません');
    const trust = resolveGitTrust(found.root, found.workspace);
    assertWorkspaceGit(trust);
    const gits = gitsFor(i.exec, trust, i.execCapped);
    const head = (
      await gits.ticket(['rev-parse', '--verify', `refs/heads/${i.branch}`])
    ).trim();
    const read = await gits.ticketCapped(diffArgs(i.baseBranch, head), {
      timeoutMs: i.timeoutMs ?? DIFF_TIMEOUT_MS,
      maxBytes: DIFF_MAX_BYTES,
    });
    const parsed = parseUnifiedDiff(read.stdout);
    if (parsed.files.length === 0)
      return failure('no_changes', 'ベースブランチからの変更がありません');
    return {
      ok: true,
      diff: {
        base: i.baseBranch,
        branch: i.branch,
        head,
        files: parsed.files,
        // 差し戻しのあとの新しいコミットに、前のラウンドのグループを当てない
        groups: reconcileReviewGroups(
          i.stored?.head === head ? i.stored.groups : [],
          parsed.files,
        ),
        truncated: parsed.truncated || read.truncated,
      },
    };
  } catch (error) {
    return failure(
      'git_failed',
      error instanceof Error ? error.message : String(error),
    );
  }
}
