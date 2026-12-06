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
  head: { sha: string };
}

/** GitHub の Issue 1 件（と、その作業ブランチの PR）を真似る */
export function fakeGitHub() {
  const pulls: FakePull[] = [];
  const merges: { number: number; body: unknown }[] = [];
  const checkRuns: { status: string; conclusion: string | null }[] = [
    { status: 'completed', conclusion: 'success' },
  ];
  const openPull = (o: Partial<FakePull> = {}): FakePull => {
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
      changed_files: 3,
      updated_at: '2026-12-01T00:00:00Z',
      head: { sha: HEAD_SHA },
      ...o,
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
    if (method === 'GET' && p.startsWith('repos/me/app/pulls?head='))
      return pulls.map((x) => ({ number: x.number }));
    const pull = pulls.find((x) =>
      p.startsWith(`repos/me/app/pulls/${x.number}`),
    );
    if (method === 'GET' && pull && p === `repos/me/app/pulls/${pull.number}`)
      return pull;
    if (method === 'GET' && p.includes('/check-runs'))
      return { check_runs: checkRuns };
    if (
      method === 'PUT' &&
      pull &&
      p === `repos/me/app/pulls/${pull.number}/merge`
    ) {
      // GitHub と同じく、承認した sha と先頭がずれていたら断る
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
 * git を真似る exec。base ブランチの WORKFLOW.md（files）と、調査の後の確認（ahead、pushed）を答える。
 * 呼ばれたコマンドは calls に残る
 */
export function fakeExec(
  state: {
    workflow?: string;
    ahead?: number;
    pushed?: string;
    head?: string;
    /** git diff --numstat の出力 */
    numstat?: string;
  } = {},
) {
  const calls: string[] = [];
  const exec: Exec = async (cmd, args) => {
    const line = `${cmd} ${args.join(' ')}`;
    calls.push(line);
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
    if (line.startsWith('git diff --numstat')) return state.numstat ?? '';
    if (line.startsWith('gh pr ready ') || line.startsWith('hop rm '))
      return '';
    throw new Error(`unexpected ${line}`);
  };
  return { exec, calls, state };
}
