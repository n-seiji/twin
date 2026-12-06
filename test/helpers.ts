import type { AgentRunOptions, AgentRunResult } from '../src/core/agent';
import type {
  ReviewOutput,
  StageOutput,
  TriageOutput,
} from '../src/core/prompts';
import type { GhApi } from '../src/core/tracker';
import type { Exec } from '../src/core/workspace';

/** 作業用のコピーの HEAD、レビューが承認したコミット、PR の先頭（既定は全部同じ） */
export const HEAD_SHA = '1111111111111111111111111111111111111111';
/** ベースブランチ（main）の先頭。ローカルの origin/main と GitHub の main が同じ（既定） */
export const BASE_SHA = '9999999999999999999999999999999999999999';
/** チケット 1 の作業ブランチ */
export const BRANCH = 'twin/app-1';

export interface FakePull {
  number: number;
  title: string;
  body: string;
  html_url: string;
  state: 'open' | 'closed';
  draft: boolean;
  merged: boolean;
  mergeable: boolean | null;
  additions: number;
  deletions: number;
  changed_files: number;
  updated_at: string;
  head: { sha: string; ref: string; repo: { full_name: string } | null };
  base: { ref: string };
  /** GET pulls/{n}/files が返すファイル（変更の大きさと触れたパスは、ここから決まる） */
  files: { filename: string; previous_filename?: string }[];
}

type Run = { status: string; conclusion: string | null };

/** 作業ブランチの先頭が sha の PR の head */
export const headAt = (sha: string) => ({
  sha,
  ref: BRANCH,
  repo: { full_name: 'me/app' },
});

/** GitHub の Issue 1 件（と、その作業ブランチの PR）を真似る */
export function fakeGitHub() {
  const pulls: FakePull[] = [];
  const merges: { number: number; body: unknown }[] = [];
  /** HEAD_SHA の check-runs。ほかのコミットは runsBySha で足す（無ければ、まだ 1 件も無い） */
  const checkRuns: Run[] = [{ status: 'completed', conclusion: 'success' }];
  const runsBySha = new Map<string, Run[]>([[HEAD_SHA, checkRuns]]);
  /** 従来の commit status API。GitHub と同じく、1 件も無ければ state は pending */
  const statusesBySha = new Map<string, { state: string }[]>();
  const readyHooks: ((pull: FakePull) => void)[] = [];
  const state = { baseSha: BASE_SHA };
  const openPull = (
    o: Partial<Omit<FakePull, 'files'>> & {
      files?: (string | { filename: string; previous_filename?: string })[];
    } = {},
  ): FakePull => {
    const { files: given, ...rest } = o;
    const files = (given ?? ['src/a.ts', 'src/b.ts', 'README.md']).map((f) =>
      typeof f === 'string' ? { filename: f } : f,
    );
    const pull: FakePull = {
      number: 7,
      title: 'feat: ログインを楽にする',
      body: 'Closes #1',
      html_url: 'https://github.com/me/app/pull/7',
      state: 'open',
      draft: true,
      merged: false,
      mergeable: true,
      additions: 10,
      deletions: 2,
      changed_files: files.length,
      updated_at: '2026-12-01T00:00:00Z',
      head: { sha: HEAD_SHA, ref: BRANCH, repo: { full_name: 'me/app' } },
      base: { ref: 'main' },
      files,
      ...rest,
    };
    pulls.push(pull);
    return pull;
  };
  const issue = {
    number: 1,
    title: 'ログインが面倒',
    body: '毎回パスワードを打つのが面倒',
    html_url: 'https://github.com/me/app/issues/1',
    state: 'open',
    updated_at: '2026-12-01T00:00:00Z',
    // 既定は種類が決まっているチケット（振り分けは各テストで確かめる）
    labels: [{ name: 'twin' }, { name: 'twin:kind/feature' }] as {
      name: string;
    }[],
  };
  const comments: {
    id: number;
    body: string;
    html_url: string;
    created_at: string;
    user: { login: string };
  }[] = [];
  const labelHistory: string[][] = [];
  let clock = 0;
  const now = () =>
    new Date(Date.UTC(2026, 11, 1, 0, 0, ++clock)).toISOString();
  const gh: GhApi = async (method, p, body) => {
    const b = body as Record<string, unknown> | undefined;
    if (method === 'GET' && p === 'repos/me/app/issues/1') return issue;
    if (method === 'GET' && p.startsWith('repos/me/app/issues/1/comments'))
      return p.includes('page=1') ? comments : [];
    if (method === 'GET' && p.startsWith('repos/me/app/labels')) return [];
    if (method === 'POST' && p === 'repos/me/app/labels') return {};
    if (method === 'POST' && p === 'repos/me/app/issues/1/comments') {
      const c = {
        id: comments.length + 1,
        body: String(b?.body),
        html_url: `u#${comments.length + 1}`,
        created_at: now(),
        user: { login: 'me' },
      };
      comments.push(c);
      return c;
    }
    if (method === 'PUT' && p === 'repos/me/app/issues/1/labels') {
      issue.labels = (b?.labels as string[]).map((name) => ({ name }));
      labelHistory.push(b?.labels as string[]);
      return issue.labels;
    }
    if (method === 'GET' && p === 'user') return { login: 'me' };
    const listed = /^repos\/me\/app\/pulls\?head=([^:&]+):([^&]+)/.exec(p);
    if (method === 'GET' && listed)
      return pulls
        .filter(
          (x) =>
            x.head.ref === listed[2] &&
            (x.head.repo?.full_name ?? '').split('/')[0] === listed[1],
        )
        .map((x) => ({ number: x.number }));
    const pull = pulls.find((x) =>
      p.startsWith(`repos/me/app/pulls/${x.number}`),
    );
    if (method === 'GET' && pull && p === `repos/me/app/pulls/${pull.number}`)
      return pull;
    const filesPage =
      /^repos\/me\/app\/pulls\/(\d+)\/files\?per_page=100&page=(\d+)$/.exec(p);
    if (
      method === 'GET' &&
      pull &&
      filesPage &&
      Number(filesPage[1]) === pull.number
    )
      return pull.files.slice(
        (Number(filesPage[2]) - 1) * 100,
        Number(filesPage[2]) * 100,
      );
    const runs = /^repos\/me\/app\/commits\/(\w+)\/check-runs/.exec(p);
    if (method === 'GET' && runs) {
      const list = runsBySha.get(runs[1] as string) ?? [];
      return { total_count: list.length, check_runs: list };
    }
    const status = /^repos\/me\/app\/commits\/(\w+)\/status$/.exec(p);
    if (method === 'GET' && status) {
      const list = statusesBySha.get(status[1] as string) ?? [];
      const bad = list.some((x) => ['failure', 'error'].includes(x.state));
      return {
        state: bad
          ? 'failure'
          : list.some((x) => x.state === 'pending') || !list.length
            ? 'pending'
            : 'success',
        statuses: list,
      };
    }
    const branch = /^repos\/me\/app\/branches\/([^?]+)$/.exec(p);
    if (method === 'GET' && branch)
      return { name: branch[1], commit: { sha: state.baseSha } };
    if (
      method === 'PUT' &&
      pull &&
      p === `repos/me/app/pulls/${pull.number}/merge`
    ) {
      // GitHub と同じく、draft、別のブランチへの PR、承認した sha と先頭がずれているものは断る
      if (pull.draft)
        throw new Error('gh api PUT merge: 405 Pull Request is still a draft');
      if (pull.base.ref !== 'main')
        throw new Error('gh api PUT merge: 405 Base branch policy prohibits');
      if (b?.sha !== pull.head.sha)
        throw new Error('gh api PUT merge: 409 Head branch was modified');
      merges.push({ number: pull.number, body });
      pull.merged = true;
      pull.state = 'closed';
      return { merged: true, sha: 'merge-commit' };
    }
    throw new Error(`unexpected ${method} ${p}`);
  };
  const reply = (text: string, login = 'me') =>
    comments.push({
      id: comments.length + 1,
      body: text,
      html_url: 'u#reply',
      created_at: now(),
      user: { login },
    });
  return {
    gh,
    issue,
    comments,
    labelHistory,
    reply,
    pulls,
    openPull,
    merges,
    checkRuns,
    runsBySha,
    statusesBySha,
    /** `gh pr ready` が動いたとき（draft が外れたあと）に呼ばれる。CI が走り出すところを真似るのに使う */
    readyHooks,
    state,
  };
}

export type Script =
  | ((o: AgentRunOptions) => Partial<AgentRunResult> & {
      output?: StageOutput | ReviewOutput | TriageOutput;
    })
  | (StageOutput | ReviewOutput | TriageOutput);

export function scriptedAgent(script: Script[]) {
  const calls: AgentRunOptions[] = [];
  const agent = async (o: AgentRunOptions): Promise<AgentRunResult> => {
    calls.push(o);
    const next = script.shift();
    if (!next)
      return {
        ok: false,
        error: 'script exhausted',
        costUsd: 0,
        turns: 0,
        blocked: [],
      };
    const r = typeof next === 'function' ? next(o) : { output: next };
    return { ok: true, costUsd: 0.01, turns: 1, blocked: [], ...r };
  };
  return { agent, calls };
}

export const advance = (
  summary: string,
  extra: Partial<StageOutput> = {},
): StageOutput => ({ summary_markdown: summary, outcome: 'advance', ...extra });
export const approve: ReviewOutput = {
  verdict: 'approve',
  findings_markdown: '問題なし',
  human_review: 'not_needed',
  human_review_reason: 'テストで確かめられた小さな変更',
  look_at: [],
};
export const approveNeedsHuman: ReviewOutput = {
  verdict: 'approve',
  findings_markdown: '動くが、権限の扱いが変わる',
  human_review: 'needed',
  human_review_reason: '権限のチェックが変わる',
  look_at: [{ file: 'src/auth.ts', lines: '10-24', why: '権限の判定' }],
};

/**
 * git と gh を真似る exec。base ブランチの WORKFLOW.md（files）、調査の後の確認（ahead、pushed）、
 * レビューと着地の前の確認（HEAD、origin/main、作業ツリー）を答える。呼ばれたコマンドは calls に残る。
 * github を渡すと、`gh pr ready` がその PR の draft を外す（本物と同じく、ready にしないとマージできない）
 */
export function fakeExec(
  state: {
    workflow?: string;
    ahead?: number;
    pushed?: string;
    head?: string;
    /** ローカルの origin/main。GitHub の main と違えば、fetch で追いつく（fetched）か、違うまま（stuck） */
    originBase?: string;
    /** git fetch origin main のあとに origin/main がこの値になる */
    afterFetchBase?: string;
    /** git status --porcelain の出力（作業ツリーの未コミットの変更） */
    dirty?: string;
    github?: ReturnType<typeof fakeGitHub>;
  } = {},
) {
  const calls: string[] = [];
  const cwds: (string | undefined)[] = [];
  const exec: Exec = async (cmd, args, opts) => {
    const line = `${cmd} ${args.join(' ')}`;
    calls.push(line);
    cwds.push(opts.cwd);
    if (line.startsWith('git show ') && line.endsWith(':WORKFLOW.md')) {
      if (state.workflow === undefined)
        throw new Error(
          "fatal: path 'WORKFLOW.md' does not exist in 'origin/main'",
        );
      return state.workflow;
    }
    if (line.startsWith('git rev-list --count')) return `${state.ahead ?? 0}\n`;
    if (line.startsWith('git ls-remote --heads')) return state.pushed ?? '';
    if (line === 'git rev-parse HEAD') return `${state.head ?? HEAD_SHA}\n`;
    if (line === 'git rev-parse origin/main')
      return `${state.originBase ?? BASE_SHA}\n`;
    if (line === 'git fetch origin main') {
      if (state.afterFetchBase) state.originBase = state.afterFetchBase;
      return '';
    }
    if (line === 'git status --porcelain --untracked-files=all')
      return state.dirty ?? '';
    if (line.startsWith('git worktree ')) return '';
    if (line.startsWith('gh pr ready ')) {
      const pull = state.github?.pulls.find((x) =>
        line.includes(` ${x.number} `),
      );
      if (pull) {
        pull.draft = false;
        for (const hook of state.github?.readyHooks ?? []) hook(pull);
      }
      return '';
    }
    if (line.startsWith('hop rm ')) return '';
    throw new Error(`unexpected ${line}`);
  };
  return { exec, calls, cwds, state };
}
