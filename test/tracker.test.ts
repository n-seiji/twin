import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { labelDefs } from '../src/core/domain';
import { DEFAULT_KINDS } from '../src/shared/definitions';
import {
  Tracker,
  ghCli,
  retryTransient,
  type GhApi,
} from '../src/core/tracker';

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

describe('Issue 作成に失敗したときの案内', () => {
  it.each([
    ['issues', 'unexpected EOF', true],
    ['issues', 'gh: Forbidden (HTTP 403)', false],
    ['issues', 'dial tcp: lookup api.github.com: no such host', false],
    ['labels', 'unexpected EOF', false],
  ] as const)('%s の %s', async (step, reason, uncertain) => {
    const tracker = new Tracker(async (method, path) => {
      if (path.endsWith('/' + step) && method === 'POST')
        throw new Error(reason);
      return [];
    });
    const result = tracker.createTicket('me/app', '課題', '初稿');
    await expect(result).rejects.toThrow(reason);
    if (uncertain)
      await expect(result).rejects.toThrow(
        '作れているかもしれません。一覧か GitHub で確かめてから、もう一度送ってください',
      );
    else await expect(result).rejects.not.toThrow('作れているかもしれません');
  });
});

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
  head: { sha: `sha${n}`, ref: 'twin/app-1' },
  base: { ref: 'main' },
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
    const headOf = (p: ReturnType<typeof rawPr>) => ({
      repo: { full_name: m[1] },
      ...p.head,
    });
    // 本物の GitHub は head で絞るが、絞れていない応答でも取り違えないことを確かめるため、ここでは絞らない。
    // 一覧の各件には head があり、checks はその sha で読む
    if (rest.startsWith('pulls?'))
      return repo.prs.map((p) => ({ number: p.number, head: headOf(p) }));
    const detail = /^pulls\/(\d+)$/.exec(rest);
    const found =
      detail && repo.prs.find((p) => p.number === Number(detail[1]));
    if (found) return { ...found, head: headOf(found) };
    const checks = /^commits\/(\w+)\/check-runs/.exec(rest);
    if (checks) return { check_runs: repo.runs?.[checks[1] as string] ?? [] };
    if (/^commits\/(\w+)\/status$/.test(rest))
      return { state: 'pending', statuses: [] };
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
        head: 'sha7',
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
    const r = await new Tracker(f.gh).listPullRequests(
      ['me/app'],
      'twin/app-1',
    );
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
    const r = await new Tracker(f.gh).listPullRequests(
      ['me/app'],
      'twin/app-1',
    );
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
      'twin/app-1',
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
      'twin/app-1',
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

  it('closed_at を closedAt に写す。開いている Issue には付けない', async () => {
    const gh: GhApi = async (_m, path) =>
      path.includes('state=closed')
        ? [
            {
              ...issue(2, 'closed', ['twin'], '2026-12-06T00:00:00Z'),
              closed_at: '2026-12-05T00:00:00Z',
            },
          ]
        : [issue(1, 'open', ['twin'], '2026-12-02T00:00:00Z')];
    const tickets = await new Tracker(gh).listTickets(
      ['me/app'],
      new Date('2026-12-07T00:00:00Z'),
    );
    expect(tickets.map((t) => [t.number, t.closedAt])).toEqual([
      [2, '2026-12-05T00:00:00Z'],
      [1, undefined],
    ]);
  });

  it('やらない（not_planned）で閉じた Issue は返さない。完了（completed）で閉じたものは返す', async () => {
    const gh: GhApi = async (_m, path) =>
      path.includes('state=closed')
        ? [
            {
              ...issue(2, 'closed', ['twin'], '2026-12-05T00:00:00Z'),
              state_reason: 'completed',
            },
            {
              ...issue(3, 'closed', ['twin'], '2026-12-04T00:00:00Z'),
              state_reason: 'not_planned',
            },
          ]
        : [];
    const tickets = await new Tracker(gh).listTickets(
      ['me/app'],
      new Date('2026-12-07T00:00:00Z'),
    );
    expect(tickets.map((t) => t.number)).toEqual([2]);
  });
});

describe('Tracker.listTickets: 種類の定義は 1 回だけ読む', () => {
  it('Issue の数に関わらず、定義の読み出しは 1 回（ファイルを Issue ごとに読まない）', async () => {
    const issues = [1, 2, 3].map((n) => ({
      number: n,
      title: `t${n}`,
      body: '',
      html_url: `https://github.com/me/app/issues/${n}`,
      state: 'open',
      updated_at: '2026-12-02T00:00:00Z',
      labels: [{ name: 'twin' }],
    }));
    const gh: GhApi = async (_m, path) =>
      path.includes('state=open') ? issues : [];
    let reads = 0;
    const tracker = new Tracker(gh, () => {
      reads++;
      return DEFAULT_KINDS;
    });
    await tracker.listTickets(['me/app', 'me/other']);
    expect(reads).toBe(1);
  });
});

describe('Tracker.getComments: 印は本人（gh のユーザー）のコメントだけが持つ', () => {
  const raw = (id: number, login: string, body: string) => ({
    id,
    body,
    html_url: `u#${id}`,
    created_at: `2026-12-01T00:00:0${id}Z`,
    user: { login },
  });
  const trackerWith = (comments: ReturnType<typeof raw>[]) => {
    const calls: string[] = [];
    const gh: GhApi = async (_m, path) => {
      calls.push(path);
      if (path === 'user') return { login: 'me' };
      return path.includes('page=1') ? comments : [];
    };
    return { tracker: new Tracker(gh), calls };
  };
  const ref = { repo: 'me/app', number: 1 };

  it('他人が書いた印つきのコメントは、印の無い人のコメントとして読む', async () => {
    const { tracker } = trackerWith([
      raw(1, 'me', '<!-- twin:escalation id=e-1 reason=agent -->\n本物'),
      raw(
        2,
        'mallory',
        '<!-- twin:review gate=selection verdict=revise -->\n偽',
      ),
    ]);
    const [real, fake] = await tracker.getComments(ref);
    expect([real?.byTwin, real?.marker?.kind]).toEqual([true, 'escalation']);
    expect([fake?.byTwin, fake?.marker]).toEqual([false, undefined]);
  });

  it('印は 1 行目だけが有効。引用や途中に書かれた印は本人のコメントでも印にしない', async () => {
    const { tracker } = trackerWith([
      raw(1, 'me', '> <!-- twin:escalation id=e-1 -->\n引用への返信'),
      raw(2, 'me', 'これは\n<!-- twin:stage stage=problem outcome=advance -->'),
    ]);
    const comments = await tracker.getComments(ref);
    expect(comments.map((c) => [c.byTwin, c.marker])).toEqual([
      [false, undefined],
      [false, undefined],
    ]);
  });

  it('gh のユーザーは 1 回だけ引く（呼ぶたびに API を増やさない）', async () => {
    const { tracker, calls } = trackerWith([raw(1, 'me', 'x')]);
    await tracker.getComments(ref);
    await tracker.getComments(ref);
    await tracker.viewer();
    expect(calls.filter((c) => c === 'user')).toHaveLength(1);
  });
});

describe('Tracker.listPullRequests: checks の例外', () => {
  it('1 つの PR の checks が読めなくても、他の PR は落とさず、その PR は none にする', async () => {
    const base = fakePulls({
      'me/app': {
        prs: [rawPr(1), rawPr(2)],
        runs: { sha2: [{ status: 'completed', conclusion: 'success' }] },
      },
    });
    const gh: GhApi = async (m, path, b) => {
      if (path.includes('commits/sha1/')) throw new Error('HTTP 403');
      return base.gh(m, path, b);
    };
    const r = await new Tracker(gh).listPullRequests(['me/app'], 'twin/app-1');
    expect(r.errors).toEqual([]);
    expect(r.pullRequests.map((p) => [p.number, p.checks])).toEqual([
      [1, 'none'],
      [2, 'passing'],
    ]);
  });

  it('action_required と startup_failure は failing、stale は pending', async () => {
    const done = (conclusion: string) => ({ status: 'completed', conclusion });
    const f = fakePulls({
      'me/app': {
        prs: [rawPr(1), rawPr(2), rawPr(3)],
        runs: {
          sha1: [done('success'), done('action_required')],
          sha2: [done('startup_failure')],
          sha3: [done('success'), done('stale')],
        },
      },
    });
    const r = await new Tracker(f.gh).listPullRequests(
      ['me/app'],
      'twin/app-1',
    );
    expect(r.pullRequests.map((p) => p.checks)).toEqual([
      'failing',
      'failing',
      'pending',
    ]);
  });
});

describe('Tracker: 種類（kind）', () => {
  const raw = (labels: string[]) => ({
    number: 1,
    title: 't',
    body: '',
    html_url: 'u',
    state: 'open',
    updated_at: '2026-12-01T00:00:00Z',
    labels: labels.map((name) => ({ name })),
  });

  it('listTickets は種類のラベルから kind と route を返す（コメントを読まない）', async () => {
    const gh: GhApi = async (_m, path) =>
      path.includes('state=open')
        ? [
            raw(['twin', 'twin:kind/docs', 'twin:implementation']),
            { ...raw(['twin']), number: 2 },
          ]
        : [];
    const [a, b] = (
      await new Tracker(gh).listTickets(['me/app'], new Date('2026-12-07'))
    ).sort((x, y) => x.number - y.number);
    expect([a?.kind, a?.route]).toEqual([
      'docs',
      ['implementation', 'review', 'report', 'done'],
    ]);
    expect(b?.kind).toBeUndefined();
    expect(b?.route).toContain('solutions');
  });

  it('setKind は種類のラベルを入れ替え、他のラベルは残す', async () => {
    const puts: string[][] = [];
    const gh: GhApi = async (method, path, body) => {
      // 書く直前に読み直したラベルから作る（手元の ticket.labels は古くてよい）
      if (method === 'GET' && path.endsWith('/issues/1'))
        return {
          labels: [
            { name: 'twin' },
            { name: 'twin:kind/docs' },
            { name: 'twin:review' },
          ],
        };
      if (method === 'GET') return [];
      if (method === 'PUT') puts.push((body as { labels: string[] }).labels);
      return {};
    };
    const ticket = {
      id: 'me/app#1',
      repo: 'me/app',
      number: 1,
      title: 't',
      body: '',
      url: 'u',
      state: 'open' as const,
      labels: ['twin'],
      stage: 'review' as const,
      needsHuman: false,
      updatedAt: '',
      kind: 'docs' as const,
      route: [],
    };
    const next = await new Tracker(gh).setKind(ticket, 'bug');
    expect(puts).toEqual([['twin', 'twin:review', 'twin:kind/bug']]);
    expect(next.kind).toBe('bug');
    expect(next.route).toContain('problem');
  });

  it('同じ repo のラベルを 1 回だけ調べ、不足分を同時に作る。作成が競合しても続ける', async () => {
    const defs = labelDefs(DEFAULT_KINDS);
    let active = 0,
      peak = 0;
    const gh = vi.fn<GhApi>(async (method, _, body) => {
      if (method === 'GET') return defs.slice(2);
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      if (
        body === undefined ||
        (body as { name: string }).name === defs[0]!.name
      )
        throw new Error('HTTP 422: already_exists');
      return body;
    });
    const tracker = new Tracker(gh);
    await Promise.all([
      tracker.ensureLabels('me/app'),
      tracker.withKinds(DEFAULT_KINDS).ensureLabels('me/app'),
    ]);
    await tracker.ensureLabels('me/app');
    expect(peak).toBe(2);
    expect(gh.mock.calls.map(([m]) => m)).toEqual(['GET', 'POST', 'POST']);
  });

  it('ghCli は標準エラーが 422 のとき、標準出力から作成の競合だけを拾う', async () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-gh-'));
    try {
      fs.writeFileSync(
        path.join(bin, 'gh'),
        `#!/bin/sh
cat >/dev/null
echo '{"errors":[{"code":"already_exists"}],"message":"非公開の本文"}'
echo 'gh: Validation Failed (HTTP 422)' >&2
exit 1
`,
        { mode: 0o755 },
      );
      await expect(
        ghCli({ PATH: bin })('POST', 'repos/me/app/labels', { name: 'twin' }),
      ).rejects.toThrow(
        /^gh api POST repos\/me\/app\/labels: gh: Validation Failed \(HTTP 422\) already_exists$/,
      );
    } finally {
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it('作成競合以外の 422 は失敗として返し、次にもう一度用意する', async () => {
    const gh = vi
      .fn<GhApi>()
      .mockResolvedValueOnce(labelDefs(DEFAULT_KINDS).slice(1))
      .mockRejectedValueOnce(new Error('HTTP 422: invalid'))
      .mockResolvedValueOnce(labelDefs(DEFAULT_KINDS));
    const tracker = new Tracker(gh);
    await expect(tracker.ensureLabels('me/app')).rejects.toThrow('invalid');
    await tracker.ensureLabels('me/app');
    expect(gh).toHaveBeenCalledTimes(3);
  });

  it.each([false, true])(
    '種類の変更は用意の後で Issue を読み、ラベル一覧の取得中に増えた他人のラベルを残す（作成=%s）',
    async (create) => {
      const calls: string[] = [];
      const ready = Promise.withResolvers<void>();
      let delayed = false;
      let labels: string[] = [];
      const gh: GhApi = async (method, path, body) => {
        if (method === 'GET' && path.includes('/labels?')) {
          calls.push('labels');
          await ready.promise;
          delayed = true;
          return labelDefs(DEFAULT_KINDS).slice(create ? 1 : 0);
        }
        if (method === 'GET') {
          calls.push('issue');
          return { number: 1, labels: delayed ? ['hotfix', 'twin'] : ['twin'] };
        }
        if (method === 'POST') {
          calls.push('create');
          return body;
        }
        calls.push('put');
        labels = (body as { labels: string[] }).labels;
        return labels;
      };
      const tracker = new Tracker(gh);
      const ref = { repo: 'me/app', number: 1 };
      const pending = tracker.setKind(ref, 'bug');
      expect(calls).toEqual(['labels']);
      ready.resolve();
      await pending;
      expect(labels).toEqual(['hotfix', 'twin', 'twin:kind/bug']);
      await tracker.setKind(ref, 'docs');
      expect(calls).toEqual([
        'labels',
        ...(create ? ['create'] : []),
        'issue',
        'put',
        'issue',
        'put',
      ]);
    },
  );

  it('ensureLabels は種類のラベルも作る', async () => {
    const created: string[] = [];
    const gh: GhApi = async (method, _p, body) => {
      if (method === 'GET') return [];
      created.push((body as { name: string }).name);
      return {};
    };
    await new Tracker(gh).ensureLabels('me/app');
    expect(created).toEqual(
      expect.arrayContaining([
        'twin:kind/feature',
        'twin:kind/bug',
        'twin:kind/docs',
        'twin:kind/investigation',
      ]),
    );
  });
});

describe('Tracker: 閉じた Issue は「あなたの番」に出さない', () => {
  const issue = (state: string) => ({
    number: 2,
    title: 't',
    body: '',
    html_url: 'u',
    state,
    updated_at: '2026-12-06T00:00:00Z',
    labels: [
      { name: 'twin' },
      { name: 'twin:problem' },
      { name: 'twin:needs-human' },
    ],
  });

  it('listTickets: closed に twin:needs-human が残っていても needsHuman は false', async () => {
    const gh: GhApi = async (_m, path) =>
      path.includes('state=closed') ? [issue('closed')] : [issue('open')];
    const tickets = await new Tracker(gh).listTickets(
      ['me/app'],
      new Date('2026-12-07'),
    );
    expect(tickets.map((t) => [t.state, t.needsHuman])).toEqual(
      expect.arrayContaining([
        ['closed', false],
        ['open', true],
      ]),
    );
  });

  it('getTicket: closed なら needsHuman は false', async () => {
    const gh: GhApi = async () => issue('closed');
    const t = await new Tracker(gh).getTicket({ repo: 'me/app', number: 2 });
    expect(t.needsHuman).toBe(false);
  });
});

describe('Tracker.listPullRequests: head を取り違えない', () => {
  it('head で絞れていない一覧が返っても、作業ブランチ以外の PR と、別の repo（fork）の PR は除く', async () => {
    const f = fakePulls({
      'me/app': {
        prs: [
          rawPr(1),
          rawPr(2, { head: { sha: 'sha2', ref: 'other-branch' } }),
          rawPr(3, {
            head: {
              sha: 'sha3',
              ref: 'twin/app-1',
              repo: { full_name: 'fork/app' },
            },
          }),
          rawPr(4, { head: { sha: 'sha4', ref: 'twin/app-1', repo: null } }),
        ],
      },
    });
    const r = await new Tracker(f.gh).listPullRequests(
      ['me/app'],
      'twin/app-1',
    );
    expect(r.pullRequests.map((p) => p.number)).toEqual([1]);
  });
});

/** getPull / getPullFiles / getChecks / getBranchSha が読む GitHub の応答 */
function fakeApi(handlers: Record<string, unknown>) {
  const paths: string[] = [];
  const gh: GhApi = async (_m, path) => {
    paths.push(path);
    if (!(path in handlers)) throw new Error(`unexpected ${path}`);
    const v = handlers[path];
    if (v instanceof Error) throw v;
    return v;
  };
  return { gh, paths };
}

describe('Tracker.getPull', () => {
  it('head、base、大きさ、draft、mergeable を返す', async () => {
    const f = fakeApi({
      'repos/me/app/pulls/7': {
        ...rawPr(7, { draft: true, mergeable: null }),
        base: { ref: 'develop' },
      },
    });
    expect(await new Tracker(f.gh).getPull('me/app', 7)).toEqual({
      head: 'sha7',
      base: 'develop',
      draft: true,
      merged: false,
      mergeable: null,
      additions: 10,
      deletions: 2,
      changedFiles: 3,
    });
  });
});

describe('Tracker.getPullFiles', () => {
  it('100 件ずつ最後まで読み、改名は元のパスも返す', async () => {
    const page = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({ filename: `f${from + i}.ts` }));
    const f = fakeApi({
      'repos/me/app/pulls/7/files?per_page=100&page=1': page(0, 100),
      'repos/me/app/pulls/7/files?per_page=100&page=2': [
        ...page(100, 1),
        { filename: 'src/new.ts', previous_filename: '.github/old.yml' },
      ],
    });
    const files = await new Tracker(f.gh).getPullFiles('me/app', 7);
    expect(files).toHaveLength(103);
    expect(files).toContain('.github/old.yml');
    expect(files).toContain('src/new.ts');
    expect(f.paths).toHaveLength(2);
  });
});

describe('Tracker.getBranchSha', () => {
  it('GitHub のブランチの先頭の sha を返す', async () => {
    const f = fakeApi({
      'repos/me/app/branches/main': { commit: { sha: 'abc' } },
    });
    expect(await new Tracker(f.gh).getBranchSha('me/app', 'main')).toBe('abc');
  });
});

describe('Tracker.getChecks（check-runs と従来の commit status をあわせて読む）', () => {
  const done = (conclusion: string) => ({ status: 'completed', conclusion });
  const checks = (
    runs: unknown[],
    statuses: { state: string }[] = [],
    state = 'pending',
    total?: number,
  ) =>
    new Tracker(
      fakeApi({
        'repos/me/app/commits/s/check-runs?per_page=100': {
          total_count: total ?? runs.length,
          check_runs: runs,
        },
        'repos/me/app/commits/s/status': { state, statuses },
      }).gh,
    ).getChecks('me/app', 's');

  it('skipped と neutral だけでは、確かめた証拠にならない（none）', async () => {
    expect(await checks([done('skipped'), done('neutral')])).toBe('none');
    expect(await checks([done('success'), done('skipped')])).toBe('passing');
  });

  it('commit status が 1 件も無いときの pending は、未完了と読まない', async () => {
    expect(await checks([done('success')], [], 'pending')).toBe('passing');
    expect(await checks([], [], 'pending')).toBe('none');
  });

  it('commit status の失敗は failing、未完了は pending、成功だけなら passing。check-runs とあわせて、失敗が先、未完了が次', async () => {
    expect(
      await checks([done('success')], [{ state: 'failure' }], 'failure'),
    ).toBe('failing');
    expect(
      await checks([done('success')], [{ state: 'error' }], 'failure'),
    ).toBe('failing');
    expect(
      await checks([done('success')], [{ state: 'pending' }], 'pending'),
    ).toBe('pending');
    expect(await checks([], [{ state: 'success' }], 'success')).toBe('passing');
    expect(
      await checks(
        [{ status: 'in_progress', conclusion: null }],
        [{ state: 'failure' }],
        'failure',
      ),
    ).toBe('failing');
  });

  it('check-runs が 100 件に収まらないときは、全部を見ていないので pending', async () => {
    expect(await checks([done('success')], [], 'pending', 150)).toBe('pending');
  });

  it('読めなければ、none にせず失敗にする（listPullRequests とは違い、マージの判断に使うため）', async () => {
    const t = new Tracker(
      fakeApi({
        'repos/me/app/commits/s/check-runs?per_page=100': new Error('HTTP 403'),
      }).gh,
    );
    await expect(t.getChecks('me/app', 's')).rejects.toThrow('403');
  });
});

describe('I-1: Issue に書くコメントは、秘密を伏せてから送る', () => {
  const gho = 'gho_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
  it('登録した値（gh のトークン、API キー）と、形のある秘密を伏せる', async () => {
    const posted: string[] = [];
    const t = new Tracker(async (method, p, body) => {
      if (method === 'GET' && p === 'user') return { login: 'me' };
      posted.push((body as { body: string }).body);
      return { id: 1, body: '', html_url: '', created_at: '', user: null };
    });
    t.setSecrets(['plain-secret-value-1234', gho]);
    await t.comment(
      { repo: 'me/app', number: 1 },
      `ok ${gho}\nkey plain-secret-value-1234\nAuthorization: token ${'a'.repeat(40)}\nsha ${'b'.repeat(40)}`,
    );
    const body = posted[0] as string;
    expect(body).not.toContain(gho);
    expect(body).not.toContain('plain-secret-value-1234');
    expect(body).not.toContain('a'.repeat(40));
    expect(body).toContain('b'.repeat(40));
  });
});

describe('retryTransient: GitHub 側の一時的な失敗', () => {
  const failing = (errors: string[]) => {
    let n = 0;
    const gh: GhApi = async () => {
      const message = errors[n++];
      if (message) throw new Error(message);
      return { ok: true };
    };
    return { gh, calls: () => n };
  };
  it('読み取り（GET）は 502 / 503 / 504 でもやり直す', async () => {
    const f = failing([
      'gh api GET x: gh: Server Error (HTTP 502)',
      'gh: HTTP 503',
    ]);
    await expect(retryTransient(f.gh, [0, 0])('GET', 'x')).resolves.toEqual({
      ok: true,
    });
    expect(f.calls()).toBe(3);
  });
  it('書き込みは 502 でもやり直さない（届いているかもしれない）', async () => {
    const f = failing(['gh api POST x: gh: Server Error (HTTP 502)']);
    await expect(retryTransient(f.gh, [0, 0])('POST', 'x', {})).rejects.toThrow(
      '502',
    );
    expect(f.calls()).toBe(1);
  });
});

describe('Tracker: 閉じる・任せるのをやめる', () => {
  const ticket = {
    id: 'me/app#1',
    repo: 'me/app',
    number: 1,
    title: 't',
    body: '',
    url: 'u',
    state: 'open' as const,
    labels: [],
    stage: 'review' as const,
    needsHuman: true,
    updatedAt: '',
    kind: 'bug' as const,
    route: [],
  };
  /** GitHub 側のラベルと呼び出し順 */
  const github = (labels: string[]) => {
    const state = { labels, patches: [] as unknown[], order: [] as string[] };
    const gh: GhApi = async (method, path, body) => {
      state.order.push(method);
      const issue = {
        number: 1,
        state: 'open',
        labels: state.labels.map((name) => ({ name })),
      };
      if (method === 'GET' && path.endsWith('/issues/1')) return issue;
      if (method === 'GET') return [];
      if (method === 'PATCH') {
        state.patches.push(body);
        return { ...issue, state: 'closed' };
      }
      if (method === 'DELETE') {
        expect(decodeURIComponent(path)).toBe(
          'repos/me/app/issues/1/labels/twin:needs-human',
        );
        state.labels = state.labels.filter((l) => l !== 'twin:needs-human');
        return state.labels.map((name) => ({ name }));
      }
      if (method === 'PUT') {
        state.labels = (body as { labels: string[] }).labels;
      }
      return {};
    };
    return { state, gh };
  };

  it.each(['completed', 'not_planned'] as const)(
    'closeIssue は state_reason %s で閉じ、twin:needs-human だけを外す',
    async (reason) => {
      const { state, gh } = github([
        'twin',
        'twin:kind/bug',
        'twin:review',
        'twin:needs-human',
        'bug',
      ]);
      const closed = await new Tracker(gh).closeIssue(ticket, reason);
      expect(state.order).toEqual(['PATCH', 'DELETE']);
      expect(state.patches).toEqual([
        { state: 'closed', state_reason: reason },
      ]);
      expect(state.labels).toEqual([
        'twin',
        'twin:kind/bug',
        'twin:review',
        'bug',
      ]);
      expect([closed.state, closed.needsHuman]).toEqual(['closed', false]);
    },
  );

  it('返答待ちでなければ PATCH だけで閉じる', async () => {
    const { state, gh } = github(['twin', 'twin:kind/docs']);
    const result = await new Tracker(gh).closeIssue(ticket, 'completed');
    expect(state.order).toEqual(['PATCH']);
    expect(result).toMatchObject({
      state: 'closed',
      kind: 'docs',
      needsHuman: false,
    });
  });

  it('閉じた直後に相談の印を外されても成功する。権限不足は伝える', async () => {
    for (const status of [404, 403]) {
      const gh = vi
        .fn<GhApi>()
        .mockResolvedValueOnce({
          number: 1,
          state: 'closed',
          labels: ['twin', 'twin:needs-human'],
        })
        .mockRejectedValueOnce(new Error('HTTP ' + status));
      const result = new Tracker(gh).closeIssue(ticket, 'completed');
      if (status === 404)
        await expect(result).resolves.toMatchObject({
          labels: ['twin'],
          needsHuman: false,
        });
      else
        await expect(result).resolves.toMatchObject({
          state: 'closed',
          needsHuman: false,
          labelError: expect.stringMatching(
            /閉じました。返答待ちの印は外せませんでした.*403/,
          ),
        });
      expect(gh).toHaveBeenCalledTimes(2);
    }
  });

  it('相談の印だけを足し引きし、その応答で段階、種類、返答待ちを更新する', async () => {
    const gh = vi
      .fn<GhApi>()
      .mockResolvedValueOnce(labelDefs(DEFAULT_KINDS))
      .mockResolvedValueOnce([
        'twin',
        'twin:implementation',
        'twin:kind/docs',
        'twin:needs-human',
      ])
      .mockResolvedValueOnce([
        { name: 'twin:review' },
        { name: 'twin:kind/bug' },
      ]);
    const tracker = new Tracker(gh);
    const waiting = await tracker.setNeedsHuman(ticket, true);
    expect(waiting).toMatchObject({
      stage: 'implementation',
      kind: 'docs',
      needsHuman: true,
    });
    const next = await tracker.setNeedsHuman(waiting, false);
    expect(next).toMatchObject({
      stage: 'review',
      kind: 'bug',
      needsHuman: false,
    });
    expect(gh.mock.calls[1]).toEqual([
      'POST',
      'repos/me/app/issues/1/labels',
      { labels: ['twin:needs-human'] },
    ]);
    expect(gh.mock.calls.map(([m]) => m)).toEqual(['GET', 'POST', 'DELETE']);
  });

  it('実行中に相談の印が無ければ Issue を読み、Issue 自体を読めない場合は止まる', async () => {
    const gh = vi
      .fn<GhApi>()
      .mockRejectedValueOnce(new Error('HTTP 404'))
      .mockResolvedValueOnce({ number: 1, labels: ['twin:kind/docs'] })
      .mockRejectedValue(new Error('HTTP 404'));
    const tracker = new Tracker(gh);
    await expect(tracker.setNeedsHuman(ticket, false)).resolves.toMatchObject({
      kind: 'docs',
      needsHuman: false,
    });
    await expect(tracker.setNeedsHuman(ticket, false)).rejects.toThrow('404');
  });

  it('closeIssue は、閉じるのに失敗したらラベルに触らない', async () => {
    const { state, gh } = github(['twin', 'twin:needs-human']);
    const failing: GhApi = async (method, path, body) => {
      if (method === 'PATCH') throw new Error('HTTP 403');
      return gh(method, path, body);
    };
    await expect(
      new Tracker(failing).closeIssue(ticket, 'completed'),
    ).rejects.toThrow('HTTP 403');
    expect(state.labels).toEqual(['twin', 'twin:needs-human']);
  });

  it('release は twin と twin:* をすべて外し、他のラベルは残す。Issue は閉じない', async () => {
    const { state, gh } = github([
      'bug',
      'twin',
      'twin:kind/bug',
      'twin:review',
      'twin:needs-human',
      'twin:wontdo',
      'twinkle',
      'good first issue',
    ]);
    const released = await new Tracker(gh).release(ticket);
    expect(state.order).toEqual(['GET', 'PUT']);
    expect(state.labels).toEqual(['bug', 'twinkle', 'good first issue']);
    expect(state.patches).toEqual([]);
    expect([released.labels, released.state, released.needsHuman]).toEqual([
      ['bug', 'twinkle', 'good first issue'],
      'open',
      false,
    ]);
  });
});

/**
 * 読み取りは、互いに待たなくてよいものを同時に始める（GitHub への 1 回が 450〜650 ms なので、待ち合わせの数がそのまま遅さになる）。
 * 応答を止めたまま、いくつの読み取りが始まったかで確かめる
 */
function gated(
  answer: (path: string) => unknown,
  /** 止めずに返す読み取り（あとの読み取りを始めるのに要る一覧など） */
  free: (path: string) => boolean = () => false,
) {
  const started: string[] = [];
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const gh: GhApi = async (_m, path) => {
    started.push(path);
    if (!free(path)) await gate;
    return answer(path);
  };
  const settle = () => new Promise((r) => setTimeout(r, 5));
  return { gh, started, open, settle };
}

describe('Tracker: 待たなくてよい読み取りは同時に始める', () => {
  it('getCheckState: check-runs と commit status は同時に読む', async () => {
    const g = gated((p) =>
      p.endsWith('/status')
        ? { state: 'pending', statuses: [] }
        : { total_count: 0, check_runs: [] },
    );
    const done = new Tracker(g.gh).getCheckState('me/app', 's');
    await g.settle();
    expect(g.started).toEqual([
      'repos/me/app/commits/s/check-runs?per_page=100',
      'repos/me/app/commits/s/status',
    ]);
    g.open();
    expect(await done).toEqual({ checks: 'none', seen: false });
  });

  it('getCheckState: 片方が失敗したら、none にせず失敗にする', async () => {
    const gh: GhApi = async (_m, path) => {
      if (path.endsWith('/status')) throw new Error('HTTP 500');
      return { total_count: 0, check_runs: [] };
    };
    await expect(new Tracker(gh).getCheckState('me/app', 's')).rejects.toThrow(
      'HTTP 500',
    );
  });

  it('getComments: 本人の名前とコメントは同時に読む', async () => {
    const g = gated((p) => (p === 'user' ? { login: 'me' } : []));
    const done = new Tracker(g.gh).getComments({ repo: 'me/app', number: 1 });
    await g.settle();
    expect(g.started.sort()).toEqual([
      'repos/me/app/issues/1/comments?per_page=100&page=1',
      'user',
    ]);
    g.open();
    expect(await done).toEqual([]);
  });

  it('listPullRequests: PR の詳細と checks は、一覧の head の sha で、互いを待たずに始める', async () => {
    const g = gated(
      (p) => {
        const rest = p.replace('repos/me/app/', '');
        if (rest.startsWith('pulls?'))
          return [
            {
              number: 7,
              head: {
                sha: 'sha7',
                ref: 'twin/app-1',
                repo: { full_name: 'me/app' },
              },
            },
          ];
        if (rest === 'pulls/7')
          return {
            ...rawPr(7),
            head: { ...rawPr(7).head, repo: { full_name: 'me/app' } },
          };
        if (rest.includes('/check-runs'))
          return {
            check_runs: [{ status: 'completed', conclusion: 'success' }],
          };
        return { state: 'success', statuses: [] };
      },
      (p) => p.includes('pulls?'),
    );
    const done = new Tracker(g.gh).listPullRequests(['me/app'], 'twin/app-1');
    await g.settle();
    // 詳細が返る前に、checks の 2 つも始まっている（段は、一覧のあとの 1 つだけ）
    expect(g.started.slice(1).sort()).toEqual([
      'repos/me/app/commits/sha7/check-runs?per_page=100',
      'repos/me/app/commits/sha7/status',
      'repos/me/app/pulls/7',
    ]);
    g.open();
    expect((await done).pullRequests.map((p) => [p.number, p.checks])).toEqual([
      [7, 'passing'],
    ]);
  });
});
describe('表示用の PR と安全判定用の REST', () => {
  const branch = 'twin/app-1',
    repo = 'me/app';
  const page = (nodes: unknown[], hasNextPage = false) => ({
    nodes,
    pageInfo: { hasNextPage },
  });
  const response = (...nodes: unknown[]) => ({
    data: { repository: { pullRequests: page(nodes) } },
  });
  const node = (n: number, contexts: unknown[] = [], more = false) => {
    const p = rawPr(n);
    return {
      number: n,
      title: p.title,
      body: p.body,
      url: p.html_url,
      state: 'OPEN',
      merged: false,
      isDraft: false,
      updatedAt: p.updated_at,
      additions: 10,
      deletions: 2,
      changedFiles: 3,
      headRefOid: p.head.sha,
      headRefName: branch,
      headRepository: { nameWithOwner: repo },
      commits: {
        nodes: [
          {
            commit: {
              oid: p.head.sha,
              statusCheckRollup: {
                state: 'SUCCESS',
                contexts: page(contexts, more),
              },
            },
          },
        ],
      },
    };
  };
  it.each([
    ['open', 'SUCCESS', 'SUCCESS', 'passing'],
    ['closed', 'SKIPPED', null, 'none'],
    ['merged', 'NEUTRAL', 'EXPECTED', 'pending'],
    ['draft', 'FAILURE', 'PENDING', 'failing'],
    ['open', 'STALE', 'ERROR', 'failing'],
    ['open', null, 'SUCCESS', 'pending'],
    ['open', 'SUCCESS', 'FAILURE', 'failing'],
    ['open', 'SUCCESS', null, 'pending', true],
  ] as const)(
    '%s / %s / %s',
    async (state, conclusion, status, checks, more = false) => {
      const run = {
        __typename: 'CheckRun',
        name: 'build',
        status: conclusion ? 'COMPLETED' : 'IN_PROGRESS',
        conclusion,
      };
      const contexts: unknown[] = [run];
      if (status)
        contexts.push({
          __typename: 'StatusContext',
          context: 'ci',
          state: status,
        });
      const merged = state === 'merged',
        draft = state === 'draft';
      const f = fakePulls({
        [repo]: {
          prs: [
            rawPr(1, {
              state: merged || state === 'closed' ? 'closed' : 'open',
              merged,
              draft,
            }),
          ],
        },
      });
      const rest: GhApi = async (m, p) =>
        p.endsWith('/status')
          ? {
              statuses: status
                ? [
                    {
                      state:
                        status === 'EXPECTED'
                          ? 'pending'
                          : status.toLowerCase(),
                    },
                  ]
                : [],
            }
          : p.includes('check-runs')
            ? {
                total_count: more ? 101 : 1,
                check_runs: [
                  {
                    status: run.status.toLowerCase(),
                    conclusion: conclusion?.toLowerCase() ?? null,
                  },
                ],
              }
            : f.gh(m, p);
      const display = vi.fn(async () =>
        response({
          ...node(1, contexts, more),
          merged,
          isDraft: draft,
          state: draft ? 'OPEN' : state.toUpperCase(),
        }),
      );
      const tracker = new Tracker(Object.assign(rest, { display }));
      const expected = await tracker.listPullRequests([repo], branch);
      expect(display).not.toHaveBeenCalled();
      expect(expected.pullRequests[0]).toMatchObject({ state, checks });
      f.paths.length = 0;
      expect(await tracker.listPullRequests([repo], branch, 'display')).toEqual(
        expected,
      );
      expect(f.paths).toEqual([]);
      expect(display).toHaveBeenCalledOnce();
    },
  );
  it('fork と別ブランチを除き、作り直しと閉じた PR が新しい順で残る', async () => {
    const f = fakePulls({
      [repo]: { prs: [rawPr(3), rawPr(1, { state: 'closed' })] },
    });
    const tracker = new Tracker(
      Object.assign(f.gh, {
        display: async () =>
          response(
            { ...node(5), headRepository: { nameWithOwner: 'fork/app' } },
            { ...node(4), headRefName: 'else' },
            node(3),
            { ...node(1), state: 'CLOSED' },
          ),
      }),
    );
    const expected = await tracker.listPullRequests([repo], branch);
    f.paths.length = 0;
    expect(await tracker.listPullRequests([repo], branch, 'display')).toEqual(
      expected,
    );
    expect(f.paths).toEqual([]);
  });
  it.each([
    new Error('HTTP 503'),
    { ...response(), errors: [{ message: 'oops' }] },
    response({ ...node(1), title: null }),
    response({ ...node(1), headRefOid: 'moved' }),
    { data: { repository: { pullRequests: page([], true) } } },
  ])('不完全な応答は REST、次回は再試行 %j', async (bad) => {
    const f = fakePulls({ [repo]: { prs: [rawPr(1)] } });
    const display = vi
      .fn()
      .mockResolvedValueOnce(bad)
      .mockResolvedValue(response());
    const tracker = new Tracker(Object.assign(f.gh, { display }));
    expect(
      (await tracker.listPullRequests([repo], branch, 'display')).pullRequests,
    ).toHaveLength(1);
    expect(
      (await tracker.listPullRequests([repo], branch, 'display')).pullRequests,
    ).toHaveLength(0);
  });
  it('権限の拒否だけ repo 別に覚え、REST も失敗したときだけ errors', async () => {
    const f = fakePulls({ 'me/bad': new Error('offline') });
    const display = vi.fn(async (r: string) =>
      r === 'me/bad' ? { errors: [{ type: 'FORBIDDEN' }] } : response(node(1)),
    );
    const tracker = new Tracker(Object.assign(f.gh, { display }));
    for (let i = 0; i < 2; i++) {
      const result = await tracker.listPullRequests(
        [repo, 'me/bad'],
        branch,
        'display',
      );
      expect(result.errors).toEqual(['me/bad: offline']);
      expect(result.pullRequests).toHaveLength(1);
    }
    expect(display.mock.calls.map((c) => c[0])).toEqual([repo, 'me/bad', repo]);
  });
});

it.each([
  ['gh: Forbidden (HTTP 403)', 1],
  ['gh: Bad credentials (HTTP 401)', 2],
  ['gh: rate limit exceeded (HTTP 403)', 2],
  ['gh: HTTP 503', 2],
])('表示の拒否と一時エラーを区別する（%s）', async (message, count) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-display-'));
  try {
    const log = path.join(dir, 'queries');
    fs.writeFileSync(
      path.join(dir, 'gh'),
      `#!/bin/sh
if [ "$2" = graphql ]; then
 echo query >> "$LOG"
 echo "$MESSAGE" >&2
 exit 1
fi
echo '[]'
`,
      { mode: 0o755 },
    );
    const tracker = new Tracker(
      ghCli({ PATH: dir, LOG: log, MESSAGE: message }),
    );
    for (let i = 0; i < 2; i++)
      expect(
        await tracker.listPullRequests(['me/app'], 'twin/app-1', 'display'),
      ).toEqual({ pullRequests: [], errors: [] });
    expect(fs.readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(count);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('まとめて読む応答が返らなければ、待ちきらずに REST で読む', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-display-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'gh'),
      `#!/bin/sh
[ "$2" = graphql ] && exec sleep 20
echo '[]'
`,
      { mode: 0o755 },
    );
    const tracker = new Tracker(ghCli({ PATH: dir }, 200));
    const started = Date.now();
    expect(
      await tracker.listPullRequests(['me/app'], 'twin/app-1', 'display'),
    ).toEqual({ pullRequests: [], errors: [] });
    expect(Date.now() - started).toBeLessThan(4000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('checks だけ権限がないときも PR 本体は残し、none にする', async () => {
  const f = fakePulls({ 'me/app': { prs: [rawPr(1)] } });
  const rest: GhApi = async (m, p) => {
    if (p.includes('/commits/')) throw new Error('denied');
    return f.gh(m, p);
  };
  const tracker = new Tracker(
    Object.assign(rest, {
      display: async () => ({
        errors: [
          {
            type: 'FORBIDDEN',
            path: ['repository', 'pullRequests', 'nodes', 0, 'commits'],
          },
        ],
      }),
    }),
  );
  expect(
    await tracker.listPullRequests(['me/app'], 'twin/app-1', 'display'),
  ).toMatchObject({
    pullRequests: [{ number: 1, checks: 'none' }],
    errors: [],
  });
});
