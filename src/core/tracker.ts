import { execFile } from 'node:child_process';
import type {
  PullRequest,
  Stage,
  Ticket,
  TicketComment,
  TicketKind,
} from '../shared/types';
import {
  BASE_LABEL,
  LABEL_DEFS,
  NEEDS_HUMAN_LABEL,
  kindFromLabels,
  labelsForKind,
  labelsForStage,
  parseMarker,
  routeFor,
  stageFromLabels,
  ticketId,
  type TicketRef,
} from './domain';
import { augmentedPath } from './env';

/**
 * Tracker（仕様書 3.2）。GitHub Issue を `gh api`（REST）で読み書きする。
 * gh は本人のアカウントでログイン済みであること。
 */

export type GhApi = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
) => Promise<unknown>;

/** 相手に届く前の失敗（名前解決、接続、TLS）。届いていないので、書き込みでもやり直してよい */
const NOT_SENT =
  /dial tcp|no such host|connection refused|TLS handshake timeout|network is unreachable/i;

/** つながらなかっただけの失敗をやり直す。GitHub が応答した失敗（4xx、5xx）はやり直さない: 書き込みが届いているかもしれない */
export function retryTransient(
  gh: GhApi,
  delaysMs: number[] = [2000, 10000, 30000],
): GhApi {
  return async (method, path, body) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await gh(method, path, body);
      } catch (error) {
        const delay = delaysMs[attempt];
        if (delay === undefined || !NOT_SENT.test(String(error))) throw error;
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  };
}

/** 実際の gh を呼ぶ */
export function ghCli(env: NodeJS.ProcessEnv = process.env): GhApi {
  return retryTransient(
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
              reject(
                new Error(
                  `gh api ${method} ${path}: ${(stderr || error.message).trim()}`,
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
}

interface RawIssue {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  state: string;
  updated_at: string;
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
  head: { sha: string };
  mergeable?: boolean | null;
}

/** マージの判断に要る、PR の今の状態 */
export interface PullStatus {
  head: string;
  draft: boolean;
  merged: boolean;
  /** GitHub がまだ判定していなければ null */
  mergeable: boolean | null;
}

interface RawCheckRun {
  status: string;
  conclusion: string | null;
}

const CLOSED_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

const FAILED_CONCLUSIONS = [
  'failure',
  'cancelled',
  'timed_out',
  'action_required',
  'startup_failure',
];

function checksOf(runs: RawCheckRun[]): PullRequest['checks'] {
  if (!runs.length) return 'none';
  if (runs.some((r) => FAILED_CONCLUSIONS.includes(r.conclusion ?? '')))
    return 'failing';
  if (runs.some((r) => r.status !== 'completed' || r.conclusion === 'stale'))
    return 'pending';
  return 'passing';
}

const labelNames = (issue: RawIssue): string[] =>
  issue.labels.map((l) => (typeof l === 'string' ? l : l.name));

function toTicket(repo: string, issue: RawIssue): Ticket {
  const labels = labelNames(issue);
  const kind = kindFromLabels(labels);
  return {
    id: ticketId({ repo, number: issue.number }),
    repo,
    number: issue.number,
    title: issue.title,
    body: issue.body ?? '',
    url: issue.html_url,
    state: issue.state === 'closed' ? 'closed' : 'open',
    labels,
    stage: stageFromLabels(labels),
    kind,
    route: routeFor(kind),
    // 閉じた Issue にラベルが残っていても、答える相手はもういない
    // 閉じた Issue にラベルが残っていても、答える相手はもういない
    needsHuman: issue.state !== 'closed' && labels.includes(NEEDS_HUMAN_LABEL),
    updatedAt: issue.updated_at,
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

export class Tracker {
  private readonly labelsReady = new Set<string>();
  private viewerLogin?: Promise<string>;

  constructor(private readonly gh: GhApi) {}

  /**
   * `twin` ラベルの付いた open の Issue（PR は除く）に加えて、直近 14 日に更新された closed の Issue。
   * PR のマージ（Closes #N）で閉じた Issue もボードに残すため。closed はラベルが途中のまま残るので、ステージは done にする
   */
  async listTickets(
    repos: string[],
    now: Date = new Date(),
  ): Promise<Ticket[]> {
    const since = new Date(now.getTime() - CLOSED_WINDOW_MS).toISOString();
    const lists = await Promise.all(
      repos.map(async (repo) => {
        const base = `repos/${repo}/issues?labels=${BASE_LABEL}&per_page=100`;
        const [open, closed] = (await Promise.all([
          this.gh('GET', `${base}&state=open`),
          this.gh('GET', `${base}&state=closed&since=${since}`),
        ])) as [RawIssue[], RawIssue[]];
        return [
          ...open.filter((i) => !i.pull_request).map((i) => toTicket(repo, i)),
          ...closed
            .filter((i) => !i.pull_request)
            .map((i): Ticket => ({ ...toTicket(repo, i), stage: 'done' })),
        ];
      }),
    );
    return lists.flat().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /**
   * 作業ブランチを head にした PR（draft・マージ済み・クローズも含む）。
   * 一覧の応答には additions などが無いので、1 件ずつ詳細を読む。
   * ある repo が読めなくても（権限が無いなど）他の repo の PR は返し、エラーは errors に残す
   */
  async listPullRequests(
    repos: string[],
    branch: string,
  ): Promise<{ pullRequests: PullRequest[]; errors: string[] }> {
    const results = await Promise.all(
      repos.map(async (repo) => {
        try {
          const owner = repo.split('/')[0];
          const listed = (await this.gh(
            'GET',
            `repos/${repo}/pulls?head=${owner}:${branch}&state=all&per_page=100`,
          )) as { number: number }[];
          const pulls = await Promise.all(
            listed.map(async ({ number }): Promise<PullRequest> => {
              const pr = (await this.gh(
                'GET',
                `repos/${repo}/pulls/${number}`,
              )) as RawPull;
              // checks が読めない（権限など）PR 1 件のために、repo の他の PR まで落とさない
              const check_runs = await this.gh(
                'GET',
                `repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`,
              ).then(
                (r) => (r as { check_runs: RawCheckRun[] }).check_runs,
                () => [] as RawCheckRun[],
              );
              return {
                repo,
                number: pr.number,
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
                checks: checksOf(check_runs),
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
      draft: Boolean(pr.draft),
      merged: Boolean(pr.merged),
      mergeable: pr.mergeable ?? null,
    };
  }

  /** sha を付けるので、承認したあとに head が動いていれば GitHub が断る */
  async mergePull(repo: string, number: number, sha: string): Promise<void> {
    await this.gh('PUT', `repos/${repo}/pulls/${number}/merge`, {
      merge_method: 'squash',
      sha,
    });
  }

  async getTicket(ref: TicketRef): Promise<Ticket> {
    return toTicket(
      ref.repo,
      (await this.gh(
        'GET',
        `repos/${ref.repo}/issues/${ref.number}`,
      )) as RawIssue,
    );
  }

  async getComments(ref: TicketRef): Promise<TicketComment[]> {
    const viewer = await this.viewer();
    const all: TicketComment[] = [];
    for (let page = 1; page <= 10; page++) {
      const batch = (await this.gh(
        'GET',
        `repos/${ref.repo}/issues/${ref.number}/comments?per_page=100&page=${page}`,
      )) as RawComment[];
      all.push(...batch.map((c) => toComment(c, viewer)));
      if (batch.length < 100) break;
    }
    return all;
  }

  /** 分身が使うラベルが無ければ作る（6.1） */
  async ensureLabels(repo: string): Promise<void> {
    if (this.labelsReady.has(repo)) return;
    const existing = new Set(
      (
        (await this.gh('GET', `repos/${repo}/labels?per_page=100`)) as {
          name: string;
        }[]
      ).map((l) => l.name),
    );
    for (const def of LABEL_DEFS) {
      if (!existing.has(def.name))
        await this.gh('POST', `repos/${repo}/labels`, def);
    }
    this.labelsReady.add(repo);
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
    })) as RawIssue;
    return toTicket(repo, issue);
  }

  /** 既存の Issue を分身に任せる（`twin` ラベルを付ける） */
  async adopt(ref: TicketRef): Promise<Ticket> {
    await this.ensureLabels(ref.repo);
    await this.gh('POST', `repos/${ref.repo}/issues/${ref.number}/labels`, {
      labels: [BASE_LABEL],
    });
    return this.getTicket(ref);
  }

  async comment(ref: TicketRef, body: string): Promise<TicketComment> {
    const viewer = await this.viewer();
    return toComment(
      (await this.gh(
        'POST',
        `repos/${ref.repo}/issues/${ref.number}/comments`,
        { body },
      )) as RawComment,
      viewer,
    );
  }

  /**
   * ラベルは全体を PUT で置き換えるので、手元の古い一覧から作ると、実行中に GitHub で変わった分（種類など）を戻してしまう。
   * 書く直前に読み直した一覧から作る
   */
  private async putLabels(
    ticket: Ticket,
    change: (labels: string[]) => string[],
  ): Promise<Ticket> {
    await this.ensureLabels(ticket.repo);
    const current = labelNames(
      (await this.gh(
        'GET',
        `repos/${ticket.repo}/issues/${ticket.number}`,
      )) as RawIssue,
    );
    const labels = change(current);
    await this.gh(
      'PUT',
      `repos/${ticket.repo}/issues/${ticket.number}/labels`,
      { labels },
    );
    const kind = kindFromLabels(labels);
    return {
      ...ticket,
      labels,
      stage: stageFromLabels(labels),
      kind,
      route: routeFor(kind),
      needsHuman: labels.includes(NEEDS_HUMAN_LABEL),
    };
  }

  setStage(ticket: Ticket, stage: Stage): Promise<Ticket> {
    return this.putLabels(ticket, (l) => labelsForStage(l, stage));
  }

  setKind(ticket: Ticket, kind: TicketKind): Promise<Ticket> {
    return this.putLabels(ticket, (l) => labelsForKind(l, kind));
  }

  setNeedsHuman(ticket: Ticket, on: boolean): Promise<Ticket> {
    return this.putLabels(ticket, (l) =>
      on
        ? [...new Set([...l, NEEDS_HUMAN_LABEL])]
        : l.filter((x) => x !== NEEDS_HUMAN_LABEL),
    );
  }

  /** gh でログインしているユーザー（本人の返信を見分けるのに使う） */
  viewer(): Promise<string> {
    this.viewerLogin ??= (
      this.gh('GET', 'user') as Promise<{ login: string }>
    ).then(
      (u) => u.login,
      (error: unknown) => {
        this.viewerLogin = undefined; // 失敗は覚えない
        throw error;
      },
    );
    return this.viewerLogin;
  }
}
