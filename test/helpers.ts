import type { AgentRunOptions, AgentRunResult } from '../src/core/agent';
import type {
  ReviewOutput,
  StageOutput,
  TriageOutput,
} from '../src/core/prompts';
import { PROFILE_UPDATE_MARK } from '../src/core/profile-feedback';
import type { GhApi } from '../src/core/tracker';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SandboxSpawn } from '../src/core/sandboxed-command';
import type { Exec, GitTrust, Workspaces } from '../src/core/workspace';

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

/**
 * 仕様の段階を含まない feature の手順を指す WORKFLOW.md。既定の feature は仕様を含むので、
 * ③ から ④ へ直接進む台本の既存のテストには、`g.setWorkflow(NO_SPEC_WORKFLOW)` で明示して渡す
 */
export const NO_SPEC_WORKFLOW = `---
routes:
  feature: [problem, solutions, selection, implementation, review, report]
---
`;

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
  const state = {
    baseSha: BASE_SHA,
    putError: undefined as string | undefined,
    /** 作業ブランチ（twin/app-1）が GitHub にあるとき、ベースより先のコミット数。undefined なら、ブランチが GitHub に無い */
    branchAhead: undefined as number | undefined,
    /** コミットどうしの比較（compare/<base>...<head>）の status。既定は head が先（ahead）。投げれば、GitHub の失敗になる */
    compare: undefined as ((base: string, head: string) => string) | undefined,
    /** 比較を頼まれた順の `<base>...<head>` */
    compares: [] as string[],
    /** POST pulls を断る（先頭から数えて、この回数だけ。メッセージは GitHub のエラーに似せる） */
    createErrors: [] as string[],
  };
  /** POST pulls の記録（作った PR のリクエストの本文、作った身元のトークン） */
  const created: { body: Record<string, unknown> }[] = [];
  /** PATCH pulls/{n}（タイトルと本文の更新）の記録 */
  const patches: { number: number; body: Record<string, unknown> }[] = [];
  /** PUT contents/{path}（ベースブランチへのコミット）の記録 */
  const puts: { path: string; body: Record<string, unknown> }[] = [];
  const blobSha = (text: string) =>
    createHash('sha1').update(text).digest('hex');
  /** GET contents/{path}?ref=<sha> が返すファイル。無ければ 404 */
  const files = new Map<string, string>();
  /** contents を読んだときの ref（GitHub のベースブランチの先頭で読んでいるかの確認用） */
  const contentRefs: string[] = [];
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
    user: { login: 'me' },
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
    if (method === 'POST' && p === 'repos/me/app/issues/1/labels') {
      const names = [
        ...new Set([
          ...issue.labels.map((l) => l.name),
          ...(b!.labels as string[]),
        ]),
      ];
      issue.labels = names.map((name) => ({ name }));
      labelHistory.push(names);
      return issue.labels;
    }
    if (method === 'DELETE' && p.startsWith('repos/me/app/issues/1/labels/')) {
      const name = decodeURIComponent(p.split('/').at(-1)!);
      issue.labels = issue.labels.filter((l) => l.name !== name);
      labelHistory.push(issue.labels.map((l) => l.name));
      return issue.labels;
    }
    if (method === 'PUT' && p === 'repos/me/app/issues/1/labels') {
      issue.labels = (b!.labels as string[]).map((name) => ({ name }));
      labelHistory.push(b!.labels as string[]);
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
        .map((x) => ({ number: x.number, head: x.head }));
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
    const content = /^repos\/me\/app\/contents\/([^?]+)\?ref=(\w+)$/.exec(p);
    if (method === 'GET' && content) {
      contentRefs.push(content[2] as string);
      const text = files.get(content[1] as string);
      if (text === undefined)
        throw new Error(`gh api GET ${p}: gh: Not Found (HTTP 404)`);
      return {
        type: 'file',
        encoding: 'base64',
        sha: blobSha(text),
        content: Buffer.from(text).toString('base64'),
      };
    }
    const put = /^repos\/me\/app\/contents\/([^?]+)$/.exec(p);
    if (method === 'PUT' && put) {
      const path = put[1] as string;
      if (state.putError) throw new Error(`gh api PUT ${p}: ${state.putError}`);
      const current = files.get(path);
      // GitHub と同じく、ファイルがあるのに sha が無い、sha が今のファイルと違う、は断る
      if (current !== undefined && b?.sha === undefined)
        throw new Error(`gh api PUT ${p}: "sha" wasn't supplied. (HTTP 422)`);
      if (current !== undefined && b?.sha !== blobSha(current))
        throw new Error(
          `gh api PUT ${p}: ${path} does not match ${String(b?.sha)} (HTTP 409)`,
        );
      puts.push({ path, body: b ?? {} });
      files.set(
        path,
        Buffer.from(String(b?.content), 'base64').toString('utf8'),
      );
      return {
        commit: {
          sha: 'c0ffee',
          html_url: 'https://github.com/me/app/commit/c0ffee',
        },
      };
    }
    const branch = /^repos\/me\/app\/branches\/([^?]+)$/.exec(p);
    if (method === 'GET' && branch) {
      if (branch[1] === BRANCH && state.branchAhead === undefined)
        throw new Error(`gh api GET ${p}: gh: Branch not found (HTTP 404)`);
      return { name: branch[1], commit: { sha: state.baseSha } };
    }
    const compare = /^repos\/me\/app\/compare\/main\.\.\.(.+)$/.exec(p);
    if (method === 'GET' && compare)
      return { ahead_by: state.branchAhead ?? 0, status: 'ahead' };
    const commits = /^repos\/me\/app\/compare\/(\w+)\.\.\.(\w+)$/.exec(p);
    if (method === 'GET' && commits) {
      state.compares.push(`${commits[1]}...${commits[2]}`);
      return {
        status: (state.compare ?? (() => 'ahead'))(
          commits[1] as string,
          commits[2] as string,
        ),
      };
    }
    if (
      method === 'PATCH' &&
      pull &&
      p === `repos/me/app/pulls/${pull.number}`
    ) {
      if (typeof b?.title === 'string') pull.title = b.title;
      if (typeof b?.body === 'string') pull.body = b.body;
      patches.push({ number: pull.number, body: b ?? {} });
      return pull;
    }
    if (method === 'POST' && p === 'repos/me/app/pulls') {
      const failure = state.createErrors.shift();
      if (failure) throw new Error(`gh api POST ${p}: ${failure}`);
      created.push({ body: b ?? {} });
      return {
        ...openPull({
          number: 100 + created.length,
          title: String(b?.title),
          body: String(b?.body),
          html_url: `https://github.com/me/app/pull/${100 + created.length}`,
          head: {
            sha: HEAD_SHA,
            ref: String(b?.head),
            repo: { full_name: 'me/app' },
          },
          base: { ref: String(b?.base) },
        }),
      };
    }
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
    created,
    patches,
    merges,
    checkRuns,
    runsBySha,
    statusesBySha,
    /** `gh pr ready` が動いたとき（draft が外れたあと）に呼ばれる。CI が走り出すところを真似るのに使う */
    readyHooks,
    state,
    files,
    contentRefs,
    puts,
    /** ベースブランチの WORKFLOW.md（GitHub にあるもの） */
    setWorkflow: (text: string | undefined) => {
      if (text === undefined) files.delete('WORKFLOW.md');
      else files.set('WORKFLOW.md', text);
    },
  };
}

export type Script =
  | ((o: AgentRunOptions) => Partial<AgentRunResult> & {
      output?: StageOutput | ReviewOutput | TriageOutput;
    })
  | (StageOutput | ReviewOutput | TriageOutput);

/**
 * 台本どおりに答えるエージェント。profile の更新案の呼び出し（道具なしの 1 回）は、段階の台本を消費せず、calls にも入れず、
 * profileCalls に残す。既定は失敗を返す（台本に無い呼び出し）。更新案を返したいテストは、profile に答えを渡す
 */
export function scriptedAgent(
  script: Script[],
  opts: { profile?: (o: AgentRunOptions) => Partial<AgentRunResult> } = {},
) {
  const calls: AgentRunOptions[] = [];
  const profileCalls: AgentRunOptions[] = [];
  const agent = async (o: AgentRunOptions): Promise<AgentRunResult> => {
    if (o.noTools && o.prompt.includes(PROFILE_UPDATE_MARK)) {
      profileCalls.push(o);
      return {
        ok: Boolean(opts.profile),
        error: opts.profile ? undefined : 'profile の更新案は台本に無い',
        costUsd: 0,
        turns: 1,
        blocked: [],
        ...opts.profile?.(o),
      };
    }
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
  return { agent, calls, profileCalls };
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
  const envs: (Record<string, string> | undefined)[] = [];
  const exec: Exec = async (cmd, args, opts) => {
    // 分身の本体の git は、危ない設定を無効にする -c を先頭に付けて動く。場面の判定には、その後ろだけを使う
    let rest = args;
    while (cmd === 'git' && rest[0] === '-c') rest = rest.slice(2);
    const line = `${cmd} ${rest.join(' ')}`;
    calls.push(line);
    cwds.push(opts.cwd);
    envs.push(opts.env);
    if (line.startsWith('git rev-list --count')) return `${state.ahead ?? 0}\n`;
    if (line.startsWith('git ls-remote --heads')) return state.pushed ?? '';
    if (line === 'git rev-parse HEAD') return `${state.head ?? HEAD_SHA}\n`;
    if (line === 'git rev-parse origin/main')
      return `${state.originBase ?? BASE_SHA}\n`;
    if (line === 'git fetch origin main') {
      if (state.afterFetchBase) state.originBase = state.afterFetchBase;
      return '';
    }
    if (
      line ===
      'git status --porcelain --untracked-files=all --ignore-submodules=all'
    )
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
  return { exec, calls, cwds, envs, state };
}

/**
 * Workspaces の代わり。ensure は作業用のコピーを返し、gitTrust は、その .git ファイルを想定どおりに書いたうえで、行き先を返す
 * （本物の git での確かめは workspace-git のテスト）
 */
export const fakeWorkspaces = (workspace: () => string) =>
  ({
    ensure: async () => workspace(),
    rootClone: async () => '/root/app',
    gitTrust: async (
      _repo: string,
      ws: string,
      _branch: string,
    ): Promise<GitTrust> => {
      const gitDir = `/root/app/.git/worktrees/${path.basename(ws)}`;
      fs.writeFileSync(path.join(ws, '.git'), `gitdir: ${gitDir}\n`);
      return {
        workspace: ws,
        root: '/root/app',
        commonDir: '/root/app/.git',
        gitDir,
      };
    },
  }) as unknown as Workspaces;

/**
 * サンドボックス越しの起動の代わり。sandbox-exec の呼び出しを記録し、中のコマンド（/bin/sh -c ...）だけを
 * サンドボックスなしで動かす（本物の sandbox-exec は test/sandboxed-command.test.ts で確かめる。入れ子では動かない）
 */
export function fakeSandboxSpawn() {
  const calls: {
    file: string;
    args: string[];
    cwd: string;
    env: Record<string, string>;
  }[] = [];
  const spawn: SandboxSpawn = (file, args, o) => {
    // 起動前の確かめ（/usr/bin/true）は、コマンドの呼び出しに数えない
    if (args.slice(2).join(' ') === '/usr/bin/true') return Promise.resolve('');
    calls.push({ file, args, cwd: o.cwd, env: o.env });
    const [cmd, ...rest] = args.slice(2);
    return new Promise((resolve, reject) =>
      execFile(
        cmd as string,
        rest,
        { cwd: o.cwd, env: o.env },
        (error, stdout, stderr) =>
          error ? reject(new Error(stderr || error.message)) : resolve(stdout),
      ),
    );
  };
  return { spawn, calls };
}

/**
 * 本人がアプリで選んだ答え。Issue に返信を書き、分身の本体が残す答えの記録（選んだ番号つき）も残す。
 * アプリを通さない確認用で、アプリの経路そのもの（TwinService.answerTicket）は test/reply-option-service.test.ts で通す
 */
export function appAnswer(
  home: { appendJsonl(file: string, record: unknown): void },
  g: { comments: { id: number; body: string }[]; reply(text: string): unknown },
  option: number,
  text: string,
): void {
  const consultation = g.comments.findLast((c) =>
    c.body.startsWith('<!-- twin:escalation'),
  );
  g.reply(text);
  home.appendJsonl('state/answers.jsonl', {
    ticket: 'me/app#1',
    commentId: g.comments.length,
    consultationCommentId: consultation?.id,
    option,
  });
}
