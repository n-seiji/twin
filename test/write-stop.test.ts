import { labelDefs } from '../src/core/domain';
import { DEFAULT_KINDS } from '../src/shared/definitions';
import fs from 'node:fs';
import { expect, it } from 'vitest';
import { Tracker, retryTransient } from '../src/core/tracker';
import { ensurePullRequest, pullCreators } from '../src/core/pull-request';
import type { RunEvent } from '../src/shared/types';
import { BRANCH, fakeGitHub } from './helpers';
import { landingEnv, labelsOf } from './landing-env';

const ref = { repo: 'me/app', number: 1 };
const env = landingEnv();

it.each([
  'comment',
  'create',
  'edit',
  'stage',
  'add',
  'remove',
  'definitions',
] as const)('%s の接続失敗の再送待ちで止めたら書かない', async (kind) => {
  const g = fakeGitHub();
  g.openPull();
  const stop = new AbortController();
  const method = {
    comment: 'POST',
    create: 'POST',
    edit: 'PATCH',
    stage: 'PUT',
    add: 'POST',
    remove: 'DELETE',
    definitions: 'POST',
  }[kind];
  let attempts = 0;
  const tracker = new Tracker(
    retryTransient(
      async (m, p, b) => {
        if (m === 'GET' && p.includes('/app/labels?'))
          return labelDefs(DEFAULT_KINDS).slice(1);
        if (
          m === method &&
          (kind === 'definitions'
            ? p.endsWith('/app/labels')
            : !p.endsWith('/app/labels'))
        ) {
          if (++attempts === 1) {
            setImmediate(() => stop.abort());
            throw new Error('dial tcp: connection refused');
          }
        }
        return g.gh(m, p, b);
      },
      [50],
    ),
    undefined,
    stop.signal,
  );
  const ticket = await tracker.getTicket(ref);
  const text = { title: '題', body: '本文' };
  const write = {
    comment: () => tracker.comment(ref, '停止後の投稿'),
    create: () =>
      tracker.createDraftPull(ref.repo, {
        ...text,
        head: BRANCH,
        base: 'main',
      }),
    edit: () => tracker.updatePull(ref.repo, 7, text),
    stage: () => tracker.setStage(ticket, 'review'),
    add: () => tracker.setNeedsHuman(ticket, true),
    remove: () => tracker.setNeedsHuman(ticket, false),
    definitions: () => tracker.ensureLabels(ref.repo),
  };
  const result = await write[kind]().catch((e) => e);
  expect(stop.signal.aborted).toBe(true);
  expect(attempts).toBe(1);
  expect(result).toBe(stop.signal.reason);
  expect(g.comments).toHaveLength(0);
});

it.each([false, true])(
  '停止しない再送と送信開始後の停止はどちらも投稿結果を受け取る（送信中に停止 %s）',
  async (during) => {
    const g = fakeGitHub();
    const stop = new AbortController();
    let attempts = 0;
    const tracker = new Tracker(
      retryTransient(
        async (m, p, b) => {
          if (m === 'POST') {
            if (++attempts === 1) throw new Error('connection refused');
            if (during) stop.abort();
          }
          return g.gh(m, p, b);
        },
        [1],
      ),
      undefined,
      stop.signal,
    );
    expect(await tracker.comment(ref, '投稿')).toMatchObject({
      id: 1,
      body: '投稿',
    });
    expect(attempts).toBe(2);
    expect(g.comments).toHaveLength(1);
  },
);

it.each(['comments', 'labels'])(
  '確認の %s の再送待ちで止めたら未投稿なら中止し、投稿済みならラベルまで付ける',
  async (target) => {
    env.setAutonomy('supervised');
    const g = env.atLanding();
    g.openPull();
    const stop = new AbortController();
    let attempts = 0;
    const gh = retryTransient(
      async (m, p, b) => {
        if (
          m === 'POST' &&
          p.endsWith('/issues/1/' + target) &&
          ++attempts === 1
        ) {
          setImmediate(() => stop.abort());
          throw new Error('no such host');
        }
        return g.gh(m, p, b);
      },
      [50],
    );
    const events: RunEvent[] = [];
    expect(
      await env.run(gh, undefined, undefined, events, { signal: stop.signal }),
    ).toBe('canceled');
    const posted = target === 'labels';
    expect(attempts).toBe(posted ? 2 : 1);
    expect(
      g.comments.filter((c) => c.body.startsWith('<!-- twin:escalation')),
    ).toHaveLength(posted ? 1 : 0);
    expect(labelsOf(g).includes('twin:needs-human')).toBe(posted);
    expect(events.filter((e) => e.kind === 'error')).toEqual([]);
    for (const file of fs.readdirSync(env.home.file('logs')))
      expect(
        env.home
          .readJsonl<{ event: string }>('logs/' + file)
          .filter((e) => e.event === 'error'),
      ).toEqual([]);
  },
);

it('App トークン取得完了時に止めたら draft を作らない', async () => {
  const g = fakeGitHub();
  g.state.branchAhead = 1;
  const stop = new AbortController();
  const tracker = new Tracker(g.gh, undefined, stop.signal);
  const creators = pullCreators({
    owner: tracker,
    repo: ref.repo,
    appId: '1',
    agentAppKey: 'fake',
    signal: stop.signal,
    mint: async () => ({ token: 'fake', expiresAt: '2030-01-01T00:00:00Z' }),
    onToken: () => stop.abort(),
    ghFor: () => g.gh,
  });
  await expect(
    ensurePullRequest({
      tracker,
      creators,
      repo: ref.repo,
      branch: BRANCH,
      baseBranch: 'main',
      ticket: { number: 1, title: '例' },
      secrets: [],
    }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(g.created).toHaveLength(0);
});

it('ラベルの用意を始めた実行を止めても、待っていた別の実行は不足分を作れる', async () => {
  const stop = new AbortController();
  let writes = 0;
  let reads = 0;
  const root = new Tracker(
    retryTransient(
      async (m) => {
        if (m === 'GET') {
          reads++;
          return labelDefs(DEFAULT_KINDS).slice(1);
        }
        if (++writes === 1) {
          setImmediate(() => stop.abort());
          throw new Error('no such host');
        }
        return {};
      },
      [50],
    ),
  );
  const first = root
    .withKinds(DEFAULT_KINDS, stop.signal)
    .ensureLabels(ref.repo);
  const second = root.withKinds(DEFAULT_KINDS).ensureLabels(ref.repo);
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  await second;
  expect({ reads, writes }).toEqual({ reads: 2, writes: 2 });
});
