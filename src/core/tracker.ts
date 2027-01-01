import { setTimeout as sleep } from 'node:timers/promises';
import { execFile } from 'node:child_process';
import { DEFAULT_KINDS, type KindDef } from '../shared/definitions';
import type {
  CloseReason,
  CloseResult,
  PullRequest,
  Stage,
  Ticket,
  TicketComment,
  TicketKind,
} from '../shared/types';
import {
  BASE_LABEL,
  labelDefs,
  NEEDS_HUMAN_LABEL,
  kindFromLabels,
  labelsForKind,
  labelsForStage,
  LABEL_PREFIX,
  KIND_LABEL_PREFIX,
  parseMarker,
  routeFor,
  routesOf,
  stageFromLabels,
  ticketId,
  type TicketRef,
} from './domain';
import { augmentedPath } from './env';
import {
  type RawCheckRun,
  checksOf,
  combineChecks,
  queryPulls,
  displayPulls,
} from './pull-display';
import { redact } from './redact';

/**
 * Tracker（仕様書 3.2）。GitHub Issue を `gh api`（REST）で読み書きする。
 * gh は本人のアカウントでログイン済みであること。
 */

export type GhApi = ((
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  signal?: AbortSignal,
) => Promise<unknown>) & {
  display?: (repo: string, branch: string) => Promise<unknown>;
};

/** 接続前の失敗だけを経て、中止された。送信後の応答喪失とは区別する。 */
export class CanceledBeforeSend extends Error {}

/** 相手に届く前の失敗（名前解決、接続、TLS）。届いていないので、書き込みでもやり直してよい */
const NOT_SENT =
  /dial tcp|no such host|connection refused|TLS handshake timeout|network is unreachable/i;

/** GitHub 側の一時的な失敗。読み取りならやり直しても害が無い */
const SERVER_BUSY = /HTTP 50[234]\b/;

/** つながらなかっただけの失敗をやり直す。GitHub が応答した失敗は、読み取りの 502/503/504 だけやり直す: 書き込みは届いているかもしれない */
export function retryTransient(
  gh: GhApi,
  delaysMs: number[] = [2000, 10000, 30000],
): GhApi {
  return async (method, path, body, signal) => {
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw new CanceledBeforeSend();
      try {
        return await gh(method, path, body);
      } catch (error) {
        const delay = delaysMs[attempt];
        const message = String(error);
        // HTTP 応答の本文にも上流への接続エラーが載りうる。こちらから届かなかった証拠にはならない。
        const notSent =
          NOT_SENT.test(message) && !/HTTP \d{3}\b/i.test(message);
        if (notSent && signal?.aborted) throw new CanceledBeforeSend();
        const retryable =
          notSent || (method === 'GET' && SERVER_BUSY.test(message));
        if (delay === undefined || !retryable) throw error;
        try {
          await sleep(delay, undefined, { signal });
        } catch (error) {
          if (signal?.aborted) throw new CanceledBeforeSend();
          throw error;
        }
      }
    }
  };
}

export function ghNeedsLogin(error: unknown): boolean {
  return (
    (error instanceof Error && 'code' in error && error.code === 4) ||
    /HTTP 401\b|bad credentials|gh auth login|not logged in|requires authentication/i.test(
      String(error),
    )
  );
}

/** 実際の gh を呼ぶ */
export function ghCli(
  env: NodeJS.ProcessEnv = process.env,
  displayTimeoutMs?: number,
): GhApi {
  const rest = retryTransient(
    (method, path, body) =>
      new Promise((resolve, reject) => {
        const args = [
          'api',
          '-X',
          method,
          path,
          '-H',
          'Accept: application/vnd.github+json',
        ];
        if (body !== undefined) args.push('--input', '-');
        const child = execFile(
          'gh',
          args,
          {
            env: { ...env, PATH: augmentedPath(env.PATH) },
            maxBuffer: 32 * 1024 * 1024,
          },
          (error, stdout, stderr) => {
            if (error) {
              // gh は HTTP ステータスを標準エラー、検証エラーの詳細を標準出力に分けて返す。
              const duplicate =
                /HTTP 422\b/.test(stderr) &&
                /"code"\s*:\s*"already_exists"/.test(stdout);
              reject(
                Object.assign(
                  new Error(
                    `gh api ${method} ${path}: ${(stderr || error.message).trim()}${duplicate ? ' already_exists' : ''}`,
                  ),
                  { code: error.code },
                ),
              );
              return;
            }
            const text = stdout.trim();
            try {
              resolve(text ? JSON.parse(text) : undefined);
            } catch {
              resolve(text);
            }
          },
        );
        if (body !== undefined) {
          child.stdin?.end(JSON.stringify(body));
        }
      }),
  );
  return Object.assign(rest, {
    display: (repo: string, branch: string) =>
      queryPulls(env, repo, branch, displayTimeoutMs),
  });
}

interface RawIssue {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  state: string;
  /** 閉じた理由（completed / not_planned など）。開いている Issue は null */
  state_reason?: string | null;
  updated_at: string;
  closed_at?: string | null;
  user: { login: string } | null;
  labels: ({ name: string } | string)[];
  pull_request?: unknown;
}

interface RawComment {
  id: number;
  body: string | null;
  html_url: string;
  created_at: string;
  user: { login: string; type?: string } | null;
  reactions?: { '+1'?: number; '-1'?: number };
}

interface RawPull {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  state: string;
  draft?: boolean;
  merged?: boolean;
  additions: number;
  deletions: number;
  changed_files: number;
  updated_at: string;
  head: { sha: string; ref: string; repo: { full_name: string } | null };
  base: { ref: string };
  mergeable?: boolean | null;
}

/** マージの判断に要る、PR の今の状態 */
export interface PullStatus {
  head: string;
  /** PR の向き先のブランチ */
  base: string;
  draft: boolean;
  merged: boolean;
  /** GitHub がまだ判定していなければ null */
  mergeable: boolean | null;
  /** 人が見る下限は、ローカルの git ではなく GitHub が数えたこの値と changed files から決める */
  additions: number;
  deletions: number;
  changedFiles: number;
}

const CLOSED_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

function labelFields(
  raw: RawIssue['labels'],
  kinds: readonly KindDef[],
  closed: boolean,
) {
  const labels = raw.map((l) => (typeof l === 'string' ? l : l.name));
  const kind = kindFromLabels(labels, kinds);
  return {
    labels,
    stage: stageFromLabels(labels),
    kind,
    route: routeFor(kind, routesOf(kinds)),
    needsHuman: !closed && labels.includes(NEEDS_HUMAN_LABEL),
  };
}

function toTicket(
  repo: string,
  issue: RawIssue,
  kinds: readonly KindDef[],
): Ticket {
  return {
    id: ticketId({ repo, number: issue.number }),
    repo,
    number: issue.number,
    title: issue.title,
    body: issue.body ?? '',
    author: issue.user?.login ?? '',
    url: issue.html_url,
    state: issue.state === 'closed' ? 'closed' : 'open',
    ...labelFields(issue.labels, kinds, issue.state === 'closed'),
    updatedAt: issue.updated_at,
    ...(issue.closed_at ? { closedAt: issue.closed_at } : {}),
  };
}

/** 分身はいつも本人の gh アカウントで書くので、印を信じるのは本人のコメントだけ。Issue は他人も書ける */
function toComment(c: RawComment, viewer: string): TicketComment {
  const body = c.body ?? '';
  const m = c.user?.login === viewer ? parseMarker(body) : undefined;
  return {
    id: c.id,
    author: c.user?.login ?? '',
    body,
    url: c.html_url,
    createdAt: c.created_at,
    byTwin: Boolean(m),
    marker: m,
    thumbsUp: c.reactions?.['+1'] ?? 0,
    thumbsDown: c.reactions?.['-1'] ?? 0,
  };
}

/** 作業ブランチを head にした PR（状態を問わない） */
export interface BranchPull {
  number: number;
  url: string;
  base: string;
  state: 'open' | 'closed' | 'merged';
  title: string;
  body: string;
}

export class Tracker {
  private readonly deniedDisplay = new Set<string>();
  private labelsReady = new Map<
    string,
    { signature: string; pending: Promise<void>; signal?: AbortSignal }
  >();
  private viewerLogin?: { request: Promise<string>; name?: string };
  /** withKinds の元。本人の名前は元の Tracker が 1 度だけ読む */
  private parent?: Tracker;
  private secrets: string[] = [];

  /**
   * kinds は、いま定義されている種類（definitions.yaml）。ラベルから種類を求めるときと、作るラベルに使う。
   * 手で編集した定義がすぐ効くよう、関数で受ける
   */
  constructor(
    private readonly gh: GhApi,
    private readonly kinds: () => readonly KindDef[] = () => DEFAULT_KINDS,
    private readonly signal?: AbortSignal,
  ) {}

  /**
   * 種類の定義を kinds に固定した Tracker（gh、ラベルの用意済みの記録、本人の名前は共有する）。
   * 1 回の実行が、途中で定義ファイルが書き換わっても、ラベルから同じ種類を読み続けるために使う
   */
  withKinds(kinds: readonly KindDef[], signal?: AbortSignal): Tracker {
    const bound = new Tracker(this.gh, () => kinds, signal);
    bound.secrets = this.secrets;
    bound.labelsReady = this.labelsReady;
    bound.parent = this.parent ?? this;
    return bound;
  }

  /**
   * `twin` ラベルの付いた open の Issue（PR は除く）に加えて、直近 14 日に更新された closed の Issue。
   * PR のマージ（Closes #N）で閉じた Issue もホームの「最近終わったもの」に残すため。closed はラベルが途中のまま残るので、ステージは done にする。
   * 「やらない」（not_planned）で閉じたものは含めない
   */
  async listTickets(
    repos: string[],
    now: Date = new Date(),
  ): Promise<Ticket[]> {
    const since = new Date(now.getTime() - CLOSED_WINDOW_MS).toISOString();
    const kinds = this.kinds(); // 定義のファイルを Issue ごとに読まない
    const owner = this.parent ?? this;
    const identity = owner.viewerLogin;
    const lists = await Promise.all(
      repos.map(async (repo) => {
        const base = `repos/${repo}/issues?labels=${BASE_LABEL}&per_page=100`;
        const [open, closed] = (await Promise.all([
          this.gh('GET', `${base}&state=open`),
          this.gh('GET', `${base}&state=closed&since=${since}`),
        ])) as [RawIssue[], RawIssue[]];
        return [
          ...open
            .filter((i) => !i.pull_request)
            .map((i) => toTicket(repo, i, kinds)),
          ...closed
            // 「やらない」で閉じたものは、終わったものではないので出さない
            .filter((i) => !i.pull_request && i.state_reason !== 'not_planned')
            .map((i): Ticket => ({
              ...toTicket(repo, i, kinds),
              stage: 'done',
            })),
        ];
      }),
    ).catch((error: unknown) => {
      if (ghNeedsLogin(error) && owner.viewerLogin === identity)
        owner.viewerLogin = undefined;
      throw error;
    });
    return lists.flat().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /**
   * 作業ブランチを head にした PR（draft・マージ済み・クローズも含む）。
   * 判定用は REST の一覧から 1 件ずつ詳細を読む。表示用だけ GraphQL でまとめて読む。
   * ある repo が読めなくても（権限が無いなど）他の repo の PR は返し、エラーは errors に残す
   */
  async listPullRequests(
    repos: string[],
    branch: string,
    mode: 'rest' | 'display' = 'rest',
  ): Promise<{ pullRequests: PullRequest[]; errors: string[] }> {
    const results = await Promise.all(
      repos.map(async (repo) => {
        try {
          if (
            mode === 'display' &&
            this.gh.display &&
            !this.deniedDisplay.has(repo)
          ) {
            try {
              const raw = await this.gh.display(repo, branch);
              return {
                pulls: displayPulls(raw, repo, branch, this.deniedDisplay),
                error: undefined,
              };
            } catch {
              // この repo だけ従来の読み方に戻し、両方失敗した場合は REST のエラーを返す。
            }
          }
          const owner = repo.split('/')[0];
          const listed = (await this.gh(
            'GET',
            `repos/${repo}/pulls?head=${owner}:${branch}&state=all&per_page=100`,
          )) as {
            number: number;
            head: {
              sha: string;
              ref: string;
              repo: { full_name: string } | null;
            };
          }[];
          // head で絞れていない応答でも、別のブランチ・別の repo（fork）の PR を自分の PR にしない
          const own = listed.filter(
            (pr) => pr.head.ref === branch && pr.head.repo?.full_name === repo,
          );
          const pulls = await Promise.all(
            own.map(async ({ number, head }): Promise<PullRequest> => {
              // 詳細（additions などは一覧に無い）と checks は、一覧の head の sha で同時に読む。
              // checks が読めない（権限など）PR 1 件のために、repo の他の PR まで落とさない
              const [pr, checks] = await Promise.all([
                this.gh(
                  'GET',
                  `repos/${repo}/pulls/${number}`,
                ) as Promise<RawPull>,
                this.getChecks(repo, head.sha).catch(() => 'none' as const),
              ]);
              return {
                repo,
                number: pr.number,
                head: pr.head.sha,
                title: pr.title,
                url: pr.html_url,
                state: pr.merged
                  ? 'merged'
                  : pr.state === 'closed'
                    ? 'closed'
                    : pr.draft
                      ? 'draft'
                      : 'open',
                body: pr.body ?? '',
                additions: pr.additions,
                deletions: pr.deletions,
                changedFiles: pr.changed_files,
                checks,
                updatedAt: pr.updated_at,
              };
            }),
          );
          return { pulls, error: undefined };
        } catch (error) {
          return {
            pulls: [] as PullRequest[],
            error: `${repo}: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
      }),
    );
    return {
      pullRequests: results.flatMap((r) => r.pulls),
      errors: results.flatMap((r) => (r.error ? [r.error] : [])),
    };
  }

  async getPull(repo: string, number: number): Promise<PullStatus> {
    const pr = (await this.gh(
      'GET',
      `repos/${repo}/pulls/${number}`,
    )) as RawPull;
    return {
      head: pr.head.sha,
      base: pr.base.ref,
      draft: Boolean(pr.draft),
      merged: Boolean(pr.merged),
      mergeable: pr.mergeable ?? null,
      additions: pr.additions,
      deletions: pr.deletions,
      changedFiles: pr.changed_files,
    };
  }

  /**
   * 作業ブランチを head にした PR を、状態を問わずすべて（draft を含む。base は問わない）。
   * head で絞れていない応答でも、別のブランチ・別の repo（fork）の PR は数えない
   */
  async findBranchPulls(repo: string, branch: string): Promise<BranchPull[]> {
    const owner = repo.split('/')[0];
    const listed = (await this.gh(
      'GET',
      `repos/${repo}/pulls?head=${owner}:${branch}&state=all&per_page=100`,
    )) as { number: number }[];
    const details = await Promise.all(
      listed.map(
        async ({ number }) =>
          (await this.gh('GET', `repos/${repo}/pulls/${number}`)) as RawPull,
      ),
    );
    return details
      .filter(
        (pr) => pr.head.ref === branch && pr.head.repo?.full_name === repo,
      )
      .map((pr) => ({
        number: pr.number,
        url: pr.html_url,
        base: pr.base.ref,
        state: pr.merged ? 'merged' : pr.state === 'closed' ? 'closed' : 'open',
        title: pr.title,
        body: pr.body ?? '',
      }));
  }

  /** 中止できるのは送る前だけ。送信後の応答は最後まで読む。 */
  private async write(
    method: Exclude<Parameters<GhApi>[0], 'GET'>,
    path: string,
    body?: unknown,
    signal = this.signal,
  ) {
    if (!signal) return this.gh(method, path, body);
    signal.throwIfAborted();
    try {
      return await this.gh(method, path, body, signal);
    } catch (error) {
      if (error instanceof CanceledBeforeSend) signal.throwIfAborted();
      throw error;
    }
  }

  isCancellation(error: unknown): boolean {
    return this.signal?.aborted === true && error === this.signal.reason;
  }

  /** PR のタイトルと本文を書き換える（それ以外は触らない） */
  async updatePull(
    repo: string,
    number: number,
    text: { title: string; body: string },
  ): Promise<void> {
    await this.write('PATCH', `repos/${repo}/pulls/${number}`, text);
  }

  /**
   * GitHub にある作業ブランチが、ベースより何コミット先か（ローカルの git ではなく GitHub が数えた値）。
   * ブランチが GitHub に無ければ exists: false（404 のときだけ。ほかの失敗は投げる）
   */
  async branchAhead(
    repo: string,
    base: string,
    branch: string,
  ): Promise<{ exists: false } | { exists: true; ahead: number }> {
    try {
      await this.gh('GET', `repos/${repo}/branches/${branch}`);
    } catch (error) {
      if (/HTTP 404|Not Found/i.test(String(error))) return { exists: false };
      throw error;
    }
    const cmp = (await this.gh(
      'GET',
      `repos/${repo}/compare/${base}...${branch}`,
    )) as { ahead_by?: unknown };
    if (typeof cmp.ahead_by !== 'number')
      throw new Error(
        `${repo} の ${branch} をベースと比べられませんでした（応答の形が違います）`,
      );
    return { exists: true, ahead: cmp.ahead_by };
  }

  /**
   * 2 つのコミットの関係（GitHub が数えたもの）。`head` が `base` の子孫なら ahead。
   * 作業用のコピーの参照は、エージェントが書き換えられるので、祖先かどうかはこちらで確かめる
   */
  async compareCommits(
    repo: string,
    base: string,
    head: string,
  ): Promise<'ahead' | 'identical' | 'behind' | 'diverged'> {
    const cmp = (await this.gh(
      'GET',
      `repos/${repo}/compare/${base}...${head}`,
    )) as { status?: unknown };
    if (
      cmp.status !== 'ahead' &&
      cmp.status !== 'identical' &&
      cmp.status !== 'behind' &&
      cmp.status !== 'diverged'
    )
      throw new Error(
        `${repo} の ${base}...${head} を比べられませんでした（応答の形が違います）`,
      );
    return cmp.status;
  }

  /**
   * draft の PR を作る。head は同じ repo の作業ブランチ（owner を付けないので、fork や別の repo にはならない）。
   * この Tracker の gh の身元（本人か、分身用の GitHub App）で作られる
   */
  async createDraftPull(
    repo: string,
    pull: { title: string; body: string; head: string; base: string },
  ): Promise<{ number: number; url: string }> {
    const made = (await this.write('POST', `repos/${repo}/pulls`, {
      ...pull,
      draft: true,
      maintainer_can_modify: false,
    })) as { number?: unknown; html_url?: unknown };
    if (typeof made?.number !== 'number' || typeof made.html_url !== 'string')
      throw new Error(
        `${repo} の PR を作りましたが、応答の形が違います（number と html_url を読めませんでした）`,
      );
    return { number: made.number, url: made.html_url };
  }

  /** PR が触れたパス（改名は元のパスも）。GitHub が数えたもので、ローカルの git の参照には頼らない */
  async getPullFiles(repo: string, number: number): Promise<string[]> {
    const paths: string[] = [];
    for (let page = 1; page <= 30; page++) {
      const batch = (await this.gh(
        'GET',
        `repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`,
      )) as { filename: string; previous_filename?: string }[];
      for (const f of batch)
        paths.push(
          f.filename,
          ...(f.previous_filename ? [f.previous_filename] : []),
        );
      if (batch.length < 100) break;
    }
    return paths;
  }

  /** GitHub にあるブランチの先頭 */
  async getBranchSha(repo: string, branch: string): Promise<string> {
    return (
      (await this.gh('GET', `repos/${repo}/branches/${branch}`)) as {
        commit: { sha: string };
      }
    ).commit.sha;
  }

  /**
   * 指定したブランチやコミットのファイルの中身。無ければ undefined（404 のときだけ。ほかの失敗は投げる:
   * 読めなかったのに「無い」と読むと、リポジトリの設定が黙って既定に戻る）
   */
  async getFile(
    repo: string,
    file: string,
    ref: string,
  ): Promise<string | undefined> {
    return (await this.readFile(repo, file, ref))?.text;
  }

  /** getFile に加えて、ファイルの blob sha（書き換えの前提条件に使う）。応答に無ければ投げる */
  async getFileWithSha(
    repo: string,
    file: string,
    ref: string,
  ): Promise<{ text: string; sha: string } | undefined> {
    const read = await this.readFile(repo, file, ref);
    if (!read) return undefined;
    if (!read.sha)
      throw new Error(
        `${repo} の ${file} の sha を読めませんでした（応答の形が違います）`,
      );
    return { text: read.text, sha: read.sha };
  }

  private async readFile(
    repo: string,
    file: string,
    ref: string,
  ): Promise<{ text: string; sha?: string } | undefined> {
    let raw: {
      type?: string;
      content?: string;
      encoding?: string;
      sha?: string;
    };
    try {
      const encoded = ref.split('/').map(encodeURIComponent).join('/');
      raw = (await this.gh(
        'GET',
        `repos/${repo}/contents/${file}?ref=${encoded}`,
      )) as typeof raw;
    } catch (error) {
      // ブランチが無い（改名、打ち間違い）ときも 404 が返る。ファイルが無いと読むと、黙って既定に戻る
      if (/No commit found for the ref|Branch not found/i.test(String(error)))
        throw error;
      if (/HTTP 404|Not Found/i.test(String(error))) return undefined;
      throw error;
    }
    if (raw.type !== 'file' || raw.encoding !== 'base64' || !raw.content)
      throw new Error(
        `${repo} の ${file} を読めませんでした（応答の形が違います）`,
      );
    return {
      text: Buffer.from(raw.content, 'base64').toString('utf8'),
      sha: raw.sha,
    };
  }

  /**
   * ベースブランチのファイルを 1 つ、Contents API でコミットする（本人の gh の認証）。
   * sha は、いま読んだファイルの blob sha（新しく作るときは無し）。ファイルがその後に変わっていれば、GitHub が断る（上書きしない）。
   * 保護されたブランチなどで断られても、ほかの経路には切り替えず、そのまま投げる
   */
  async putFile(
    repo: string,
    file: string,
    args: { branch: string; message: string; text: string; sha?: string },
  ): Promise<{ commitUrl: string }> {
    const res = (await this.gh('PUT', `repos/${repo}/contents/${file}`, {
      message: args.message,
      content: Buffer.from(args.text, 'utf8').toString('base64'),
      branch: args.branch,
      ...(args.sha ? { sha: args.sha } : {}),
    })) as { commit?: { sha?: string; html_url?: string } } | undefined;
    const sha = res?.commit?.sha;
    const url = res?.commit?.html_url;
    return {
      commitUrl:
        url && url.startsWith(`https://github.com/${repo}/`)
          ? url
          : sha
            ? `https://github.com/${repo}/commit/${sha}`
            : `https://github.com/${repo}/blob/${args.branch}/${file}`,
    };
  }

  /**
   * コミットのチェックの状態。check-runs（GitHub Actions など）と、従来の commit status をあわせる。
   * 読めなければ投げる（none にすると、確かめていないのに確かめた扱いになる）
   */
  async getChecks(repo: string, sha: string): Promise<PullRequest['checks']> {
    return (await this.getCheckState(repo, sha)).checks;
  }

  /**
   * getChecks に加えて、check-runs か commit status が 1 件でもあったか（skipped と neutral も数える）。
   * draft のあいだに飛ばされたチェックは checks では none になるが、ready のあとに別のチェックが走り出すことがある
   */
  async getCheckState(
    repo: string,
    sha: string,
  ): Promise<{ checks: PullRequest['checks']; seen: boolean }> {
    const [runs, status] = (await Promise.all([
      this.gh('GET', `repos/${repo}/commits/${sha}/check-runs?per_page=100`),
      this.gh('GET', `repos/${repo}/commits/${sha}/status`),
    ])) as [
      { total_count?: number; check_runs: RawCheckRun[] },
      { state: string; statuses: { state: string }[] },
    ];
    const checks = combineChecks(
      checksOf(runs.check_runs),
      // 100 件に収まらないときは、見ていない分があるので終わっていない扱い
      (runs.total_count ?? 0) > runs.check_runs.length ? 'pending' : 'none',
      // 状態が 1 件も無いと、GitHub は state を pending で返す。それは未完了ではない
      !status.statuses.length
        ? 'none'
        : status.statuses.some((x) => ['failure', 'error'].includes(x.state))
          ? 'failing'
          : status.statuses.some((x) => x.state === 'pending')
            ? 'pending'
            : 'passing',
    );
    return {
      checks,
      seen:
        runs.check_runs.length > 0 ||
        (runs.total_count ?? 0) > 0 ||
        status.statuses.length > 0,
    };
  }

  /** sha を付けるので、承認したあとに head が動いていれば GitHub が断る */
  async mergePull(
    repo: string,
    number: number,
    sha: string,
    signal: AbortSignal,
  ): Promise<void> {
    await this.gh(
      'PUT',
      `repos/${repo}/pulls/${number}/merge`,
      {
        merge_method: 'squash',
        sha,
      },
      signal,
    );
  }

  async getTicket(ref: TicketRef): Promise<Ticket> {
    return toTicket(
      ref.repo,
      (await this.gh(
        'GET',
        `repos/${ref.repo}/issues/${ref.number}`,
      )) as RawIssue,
      this.kinds(),
    );
  }

  async getComments(ref: TicketRef): Promise<TicketComment[]> {
    // 本人の名前はコメントを読んだあとに使うだけなので、同時に引く
    const [viewer, raw] = await Promise.all([
      this.viewer(),
      this.readComments(ref),
    ]);
    return raw.map((c) => toComment(c, viewer));
  }

  private async readComments(ref: TicketRef): Promise<RawComment[]> {
    const all: RawComment[] = [];
    for (let page = 1; page <= 10; page++) {
      const batch = (await this.gh(
        'GET',
        `repos/${ref.repo}/issues/${ref.number}/comments?per_page=100&page=${page}`,
      )) as RawComment[];
      all.push(...batch);
      if (batch.length < 100) break;
    }
    return all;
  }

  async ensureLabels(repo: string): Promise<void> {
    const kinds = this.kinds();
    const signature = kinds.map((k) => k.id + ':' + k.name).join('\n');
    const known = this.labelsReady.get(repo);
    if (known?.signature === signature) {
      try {
        return await known.pending;
      } catch (error) {
        // 用意を始めた実行だけが止まった場合、待っていた別の実行は不足分を調べ直す。
        if (!known.signal?.aborted || error !== known.signal.reason)
          throw error;
        this.signal?.throwIfAborted();
        return this.ensureLabels(repo);
      }
    }
    const pending = this.createMissingLabels(repo, kinds);
    this.labelsReady.set(repo, { signature, pending, signal: this.signal });
    try {
      await pending;
    } catch (error) {
      if (this.labelsReady.get(repo)?.pending === pending)
        this.labelsReady.delete(repo);
      throw error;
    }
  }

  private async createMissingLabels(repo: string, kinds: readonly KindDef[]) {
    const path = 'repos/' + repo + '/labels';
    const current = (await this.gh('GET', path + '?per_page=100')) as {
      name: string;
    }[];
    const existing = new Set(current.map((l) => l.name));
    const missing = labelDefs(kinds).filter((d) => !existing.has(d.name));
    const results = await Promise.allSettled(
      missing.map(async (def) => {
        try {
          await this.write('POST', path, def);
        } catch (error) {
          if (
            !/HTTP 422\b/.test(String(error)) ||
            !/\balready_exists\b/.test(String(error))
          )
            throw error;
        }
      }),
    );
    const failed = results.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
  }

  async createTicket(
    repo: string,
    title: string,
    body: string,
  ): Promise<Ticket> {
    await this.ensureLabels(repo);
    const issue = (await this.gh('POST', `repos/${repo}/issues`, {
      title,
      body,
      labels: [BASE_LABEL],
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (NOT_SENT.test(message) || /HTTP 4\d\d\b/i.test(message)) throw error;
      throw new Error(
        `${message}\n作れているかもしれません。一覧か GitHub で確かめてから、もう一度送ってください`,
        { cause: error },
      );
    })) as RawIssue;
    return toTicket(repo, issue, this.kinds());
  }

  /** 既存の Issue を分身に任せる（`twin` ラベルを付ける） */
  async adopt(ref: TicketRef): Promise<Ticket> {
    await this.ensureLabels(ref.repo);
    await this.write('POST', `repos/${ref.repo}/issues/${ref.number}/labels`, {
      labels: [BASE_LABEL],
    });
    return this.getTicket(ref);
  }

  /** 任せるのをやめる。`twin` と `twin:*` をすべて外す。Issue は開いたまま */
  async release(ref: TicketRef): Promise<Ticket> {
    const current = await this.getTicket(ref);
    return this.writeLabels(
      current,
      current.labels.filter(
        (l) => l !== BASE_LABEL && !l.startsWith(LABEL_PREFIX),
      ),
    );
  }

  /**
   * 理由をつけて Issue を閉じ、相談の印を外す。閉じるのを先にする:
   * 閉じる前に印だけ外れて失敗すると、開いたまま相談だけが消える（閉じた Issue の印は、needsHuman に数えない）
   */
  async closeIssue(ref: TicketRef, reason: CloseReason): Promise<CloseResult> {
    const issue = (await this.gh(
      'PATCH',
      `repos/${ref.repo}/issues/${ref.number}`,
      {
        state: 'closed',
        state_reason: reason,
      },
    )) as RawIssue;
    const closed = toTicket(ref.repo, issue, this.kinds());
    if (!closed.labels.includes(NEEDS_HUMAN_LABEL)) return closed;
    try {
      return await this.setNeedsHuman(closed, false);
    } catch (error) {
      return {
        ...closed,
        labelError: `閉じました。返答待ちの印は外せませんでした（${error instanceof Error ? error.message : String(error)}）`,
      };
    }
  }

  /** この実行で、Issue のコメントに出してはいけない値（gh のトークン、API キー） */
  setSecrets(values: string[]): void {
    this.secrets = values;
  }

  async comment(
    ref: TicketRef,
    body: string,
    signal = this.signal,
  ): Promise<TicketComment> {
    const viewer = await this.viewer();
    return toComment(
      (await this.write(
        'POST',
        `repos/${ref.repo}/issues/${ref.number}/comments`,
        // エージェントの出力や、止めたコマンドの全文は、トークンを含みうる。Issue は残り続け、共有もされる
        { body: redact(body, this.secrets) },
        signal,
      )) as RawComment,
      viewer,
    );
  }

  /**
   * ラベルは全体を PUT で置き換えるので、手元の古い一覧から作ると、実行中に GitHub で変わった分（種類など）を戻してしまう。
   * 書く直前に読み直した一覧から作る
   */
  private async putLabels(
    ref: TicketRef,
    change: (current: Ticket) => string[],
  ): Promise<Ticket> {
    await this.ensureLabels(ref.repo);
    const current = await this.getTicket(ref);
    return this.writeLabels(current, change(current));
  }

  private async writeLabels(ticket: Ticket, labels: string[]): Promise<Ticket> {
    await this.write(
      'PUT',
      `repos/${ticket.repo}/issues/${ticket.number}/labels`,
      { labels },
    );
    return {
      ...ticket,
      ...labelFields(labels, this.kinds(), ticket.state === 'closed'),
    };
  }

  setStage(ticket: Ticket, stage: Stage): Promise<Ticket> {
    return this.putLabels(ticket, (t) => labelsForStage(t.labels, stage));
  }

  setKind(
    ref: TicketRef,
    kind: TicketKind,
    by: 'owner' | 'twin' = 'twin',
  ): Promise<Ticket> {
    return this.putLabels(ref, (t) => {
      const labels = labelsForKind(t.labels, kind);
      // 消えた種類の選び直しには確認コメントが無い。本人が選んだときだけ、返答待ちも一緒に外す。
      return by === 'owner' &&
        !t.kind &&
        t.labels.some((l) => l.startsWith(KIND_LABEL_PREFIX))
        ? labels.filter((l) => l !== NEEDS_HUMAN_LABEL)
        : labels;
    });
  }

  async setNeedsHuman(ticket: Ticket, on: boolean): Promise<Ticket> {
    const path = `repos/${ticket.repo}/issues/${ticket.number}/labels`;
    let labels: RawIssue['labels'];
    if (on) {
      await this.ensureLabels(ticket.repo);
      labels = (await this.write('POST', path, {
        labels: [NEEDS_HUMAN_LABEL],
      })) as RawIssue['labels'];
    } else {
      try {
        labels = (await this.write(
          'DELETE',
          path + '/' + encodeURIComponent(NEEDS_HUMAN_LABEL),
        )) as RawIssue['labels'];
      } catch (error) {
        if (!/HTTP 404\b/.test(String(error))) throw error;
        // 実行中は Issue 自体の消失を「印がもう無い」と取り違えない。
        if (ticket.state !== 'closed') return this.getTicket(ticket);
        labels = ticket.labels.filter((l) => l !== NEEDS_HUMAN_LABEL);
      }
    }
    return {
      ...ticket,
      ...labelFields(labels, this.kinds(), ticket.state === 'closed'),
    };
  }

  get cachedViewer(): string | undefined {
    return (this.parent ?? this).viewerLogin?.name;
  }

  /** gh でログインしているユーザー（本人の返信を見分けるのに使う） */
  viewer(): Promise<string> {
    if (this.parent) return this.parent.viewer();
    if (this.viewerLogin) return this.viewerLogin.request;
    const request = (this.gh('GET', 'user') as Promise<{ login: string }>)
      .then(({ login }) => {
        if (!login) throw new Error('gh の本人名を取得できませんでした');
        if (this.viewerLogin?.request === request)
          this.viewerLogin.name = login;
        return login;
      })
      .catch((error: unknown) => {
        if (this.viewerLogin?.request === request) this.viewerLogin = undefined;
        throw error;
      });
    this.viewerLogin = { request };
    return request;
  }
}
