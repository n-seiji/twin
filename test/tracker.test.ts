import { describe, expect, it } from 'vitest';
import { Tracker, retryTransient, type GhApi } from '../src/core/tracker';

const failing = (errors: string[]): { gh: GhApi; calls: () => number } => {
  let n = 0;
  return {
    gh: async () => {
      const message = errors[n++];
      if (message) throw new Error(message);
      return { ok: true };
    },
    calls: () => n,
  };
};

describe('retryTransient', () => {
  it('つながらなかっただけの失敗はやり直す', async () => {
    const f = failing([
      'gh api POST x: Post "https://api.github.com/x": dial tcp 20.27.177.116:443: i/o timeout',
    ]);
    await expect(
      retryTransient(f.gh, [0, 0])('POST', 'x', {}),
    ).resolves.toEqual({ ok: true });
    expect(f.calls()).toBe(2);
  });

  it('GitHub が断った失敗はやり直さない（同じコメントを二重に書かない）', async () => {
    const f = failing(['gh api POST x: HTTP 422: Validation Failed']);
    await expect(retryTransient(f.gh, [0, 0])('POST', 'x', {})).rejects.toThrow(
      '422',
    );
    expect(f.calls()).toBe(1);
  });

  it('やり直しても続けば、最後の失敗を返す', async () => {
    const f = failing([
      'dial tcp: i/o timeout',
      'dial tcp: i/o timeout',
      'dial tcp: i/o timeout',
    ]);
    await expect(retryTransient(f.gh, [0, 0])('GET', 'x')).rejects.toThrow(
      'i/o timeout',
    );
    expect(f.calls()).toBe(3);
  });
});

const rawPr = (n: number, over: Record<string, unknown> = {}) => ({
  number: n,
  title: `PR ${n}`,
  body: `本文 ${n}`,
  html_url: `https://github.com/me/app/pull/${n}`,
  state: 'open',
  draft: false,
  merged: false,
  additions: 10,
  deletions: 2,
  changed_files: 3,
  updated_at: '2026-12-01T00:00:00Z',
  head: { sha: `sha${n}` },
  ...over,
});

/** repo ごとの PR（一覧は要約だけ、詳細に additions などがある）と check-runs を返す GhApi */
function fakePulls(
  repos: Record<
    string,
    | { prs: ReturnType<typeof rawPr>[]; runs?: Record<string, unknown[]> }
    | Error
  >,
) {
  const paths: string[] = [];
  const gh: GhApi = async (_method, path) => {
    paths.push(path);
    const m = /^repos\/([^/]+\/[^/]+)\/(.*)$/.exec(path);
    const repo = repos[m?.[1] ?? ''];
    if (!m || !repo) throw new Error(`unexpected ${path}`);
    if (repo instanceof Error) throw repo;
    const rest = m[2] as string;
    if (rest.startsWith('pulls?'))
      return repo.prs.map((p) => ({ number: p.number }));
    const detail = /^pulls\/(\d+)$/.exec(rest);
    if (detail) return repo.prs.find((p) => p.number === Number(detail[1]));
    const checks = /^commits\/(\w+)\/check-runs/.exec(rest);
    if (checks) return { check_runs: repo.runs?.[checks[1] as string] ?? [] };
    throw new Error(`unexpected ${path}`);
  };
  return { gh, paths };
}

describe('Tracker.listPullRequests', () => {
  it('作業ブランチを head にした PR を、詳細と checks つきで返す', async () => {
    const f = fakePulls({
      'me/app': {
        prs: [rawPr(7)],
        runs: { sha7: [{ status: 'completed', conclusion: 'success' }] },
      },
    });
    const r = await new Tracker(f.gh).listPullRequests(
      ['me/app'],
      'twin/app-1',
    );
    expect(f.paths[0]).toContain('pulls?head=me:twin/app-1&state=all');
    expect(r.errors).toEqual([]);
    expect(r.pullRequests).toEqual([
      {
        repo: 'me/app',
        number: 7,
        title: 'PR 7',
        url: 'https://github.com/me/app/pull/7',
        state: 'open',
        body: '本文 7',
        additions: 10,
        deletions: 2,
        changedFiles: 3,
        checks: 'passing',
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ]);
  });

  it('state: draft / open / merged / closed に分ける', async () => {
    const f = fakePulls({
      'me/app': {
        prs: [
          rawPr(1, { draft: true }),
          rawPr(2),
          rawPr(3, { state: 'closed', merged: true }),
          rawPr(4, { state: 'closed' }),
        ],
      },
    });
    const r = await new Tracker(f.gh).listPullRequests(['me/app'], 'b');
    expect(r.pullRequests.map((p) => p.state)).toEqual([
      'draft',
      'open',
      'merged',
      'closed',
    ]);
  });

  it('checks: 失敗があれば failing、未完了があれば pending、全部終われば passing、無ければ none', async () => {
    const done = (conclusion: string) => ({ status: 'completed', conclusion });
    const f = fakePulls({
      'me/app': {
        prs: [rawPr(1), rawPr(2), rawPr(3), rawPr(4), rawPr(5)],
        runs: {
          sha1: [done('success'), done('timed_out')],
          sha2: [done('success'), { status: 'in_progress', conclusion: null }],
          sha3: [done('success'), done('skipped'), done('neutral')],
          sha4: [],
          sha5: [done('cancelled'), { status: 'queued', conclusion: null }],
        },
      },
    });
    const r = await new Tracker(f.gh).listPullRequests(['me/app'], 'b');
    expect(r.pullRequests.map((p) => p.checks)).toEqual([
      'failing',
      'pending',
      'passing',
      'none',
      'failing',
    ]);
  });

  it('複数の repo の PR をまとめる', async () => {
    const f = fakePulls({
      'me/app': { prs: [rawPr(1)] },
      'me/api': { prs: [rawPr(2), rawPr(3)] },
    });
    const r = await new Tracker(f.gh).listPullRequests(
      ['me/app', 'me/api'],
      'b',
    );
    expect(r.pullRequests.map((p) => `${p.repo}#${p.number}`)).toEqual([
      'me/app#1',
      'me/api#2',
      'me/api#3',
    ]);
  });

  it('1 つの repo が失敗しても他の repo の PR は返し、エラーは別に返す', async () => {
    const f = fakePulls({
      'me/app': { prs: [rawPr(1)] },
      'me/secret': new Error('HTTP 404: Not Found'),
    });
    const r = await new Tracker(f.gh).listPullRequests(
      ['me/secret', 'me/app'],
      'b',
    );
    expect(r.pullRequests.map((p) => p.number)).toEqual([1]);
    expect(r.errors).toEqual([expect.stringContaining('me/secret')]);
    expect(r.errors[0]).toContain('404');
  });
});

describe('Tracker.listTickets', () => {
  const issue = (n: number, state: string, labels: string[], at: string) => ({
    number: n,
    title: `t${n}`,
    body: '',
    html_url: `https://github.com/me/app/issues/${n}`,
    state,
    updated_at: at,
    labels: labels.map((name) => ({ name })),
  });

  it('open の Issue に加えて、直近 14 日に更新された closed の Issue を done として返す', async () => {
    const paths: string[] = [];
    const gh: GhApi = async (_m, path) => {
      paths.push(path);
      if (path.includes('state=open'))
        return [
          issue(1, 'open', ['twin', 'twin:review'], '2026-12-02T00:00:00Z'),
        ];
      if (path.includes('state=closed'))
        return [
          // PR の "Closes #N" で閉じた Issue。ラベルは途中のまま残っている
          issue(2, 'closed', ['twin', 'twin:report'], '2026-12-05T00:00:00Z'),
          {
            ...issue(3, 'closed', ['twin'], '2026-12-04T00:00:00Z'),
            pull_request: {},
          },
        ];
      throw new Error(`unexpected ${path}`);
    };
    const tickets = await new Tracker(gh).listTickets(
      ['me/app'],
      new Date('2026-12-07T00:00:00Z'),
    );
    expect(paths.find((p) => p.includes('state=closed'))).toContain(
      'since=2026-11-23T00:00:00.000Z',
    );
    expect(tickets.map((t) => [t.number, t.state, t.stage])).toEqual([
      [2, 'closed', 'done'],
      [1, 'open', 'review'],
    ]);
  });
});
