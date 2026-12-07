import { describe, expect, it } from 'vitest';
import type { Ticket, TicketComment } from '../src/shared/types';
import {
  buildPullRequest,
  ensurePullRequest,
  parsePullProposal,
  plainGitHubError,
  prFailedEscalation,
  prRetryRequested,
  pullCreators,
  recoverBlocker,
} from '../src/core/pull-request';
import { Tracker } from '../src/core/tracker';
import { escalationComment } from '../src/core/prompts';
import { fakeGitHub } from './helpers';

describe('parsePullProposal（外から来るデータ）', () => {
  it('title と body の文字列だけを読む。空や形の崩れは捨てる', () => {
    expect(parsePullProposal({ title: ' t ', body: ' b ', head: 'x' })).toEqual(
      {
        title: 't',
        body: 'b',
      },
    );
    expect(parsePullProposal({ title: 3, body: null })).toBeUndefined();
    expect(parsePullProposal('x')).toBeUndefined();
    expect(parsePullProposal({ title: '  ' })).toBeUndefined();
  });
});

describe('buildPullRequest', () => {
  const base = {
    repo: 'me/app',
    ticket: { number: 7, title: '題', kind: 'bug' as const },
  };
  it('Closes は、プログラムが書く 1 行だけ。エージェントが書いた閉じる語は、自分の Issue のものも落とす', () => {
    const { body } = buildPullRequest({
      ...base,
      proposal: { body: 'fixes #7\nResolves other/repo#3\nCloses #8' },
    });
    expect(body.match(/\bcloses\b/gi)).toHaveLength(1);
    expect(body).toContain('\n\nCloses #7\n');
  });
  it('提案が無ければ、種類と Issue の題から作る（バグは fix:）', () => {
    expect(buildPullRequest(base).title).toBe('fix: 題');
    expect(
      buildPullRequest({ ...base, ticket: { ...base.ticket, kind: 'docs' } })
        .title,
    ).toBe('docs: 題');
  });
  it('秘密の値を伏せる', () => {
    const { title, body } = buildPullRequest({
      ...base,
      proposal: {
        title: 'fix: token-abcdefgh-1234',
        body: 'token-abcdefgh-1234',
      },
      secrets: ['token-abcdefgh-1234'],
    });
    expect(title + body).not.toContain('token-abcdefgh');
  });
});

describe('ensurePullRequest', () => {
  const ctx = (g: ReturnType<typeof fakeGitHub>, extra = {}) => {
    const tracker = new Tracker(g.gh);
    return {
      tracker,
      repo: 'me/app',
      branch: 'twin/app-1',
      baseBranch: 'main',
      ticket: { number: 1, title: '題' },
      secrets: [],
      creators: pullCreators({
        owner: tracker,
        repo: 'me/app',
        mint: async () => {
          throw new Error('使わない');
        },
        ghFor: () => g.gh,
      }),
      ...extra,
    };
  };

  it('別のブランチ・別の repo の PR は、この作業ブランチの PR に数えない', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    g.openPull({
      number: 9,
      head: { sha: 'a', ref: 'twin/app-1', repo: { full_name: 'fork/app' } },
    });
    const r = await ensurePullRequest(ctx(g));
    expect(r.kind).toBe('created');
  });

  it('作った直後に別の経路でできていた（422）なら、成功として扱う', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    const c = ctx(g);
    g.state.createErrors = ['A pull request already exists (HTTP 422)'];
    // 作る呼び出しの失敗のあとに PR が現れる、を真似る
    const orig = g.gh;
    let first = true;
    const wrapped = async (
      m: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
      p: string,
      b?: unknown,
    ) => {
      try {
        return await orig(m, p, b);
      } catch (e) {
        if (m === 'POST' && first) {
          first = false;
          g.openPull({ number: 5 });
        }
        throw e;
      }
    };
    const r = await ensurePullRequest({
      ...c,
      tracker: new Tracker(wrapped),
      creators: pullCreators({
        owner: new Tracker(wrapped),
        repo: 'me/app',
        mint: async () => {
          throw new Error('x');
        },
        ghFor: () => wrapped,
      }),
    });
    expect(r).toMatchObject({ kind: 'exists', number: 5 });
  });

  it('App で作る途中の 422（内容を断られた）は、本人の身元に切り替えず、失敗として返す', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    const tracker = new Tracker(g.gh);
    const ownerPosts: string[] = [];
    const r = await ensurePullRequest({
      ...ctx(g),
      creators: pullCreators({
        owner: new Tracker(async (m, p, b) => {
          if (m === 'POST') ownerPosts.push(p);
          return g.gh(m, p, b);
        }),
        appId: '1',
        agentAppKey: 'PEM',
        repo: 'me/app',
        mint: async () => ({ token: 't', expiresAt: '2999-01-01T00:00:00Z' }),
        ghFor: () => async (m, p) => {
          throw new Error(`gh api ${m} ${p}: Validation Failed (HTTP 422)`);
        },
      }),
      tracker,
    });
    expect(r.kind).toBe('failed');
    expect(ownerPosts).toEqual([]);
  });
});

describe('plainGitHubError と確認の文', () => {
  it('HTTP の状態を平易な言葉にして、原文を添える。トークンは伏せる', () => {
    const text = plainGitHubError(
      'gh api POST repos/me/app/pulls: Bad credentials ghp_abcdefghijklmnopqrstuvwxyz0123 (HTTP 401)',
    );
    expect(text).toContain('認証を受け付けませんでした');
    expect(text).toContain('Bad credentials');
    expect(text).not.toContain('ghp_');
    expect(plainGitHubError('x (HTTP 422)')).toContain('受け付けませんでした');
    expect(plainGitHubError('dial tcp: no such host')).toContain(
      '接続できません',
    );
  });
  it('選択肢は「もう一度試す」と「方針を書いて指示する」だけ。本人が PR を作る案は無い', () => {
    const e = prFailedEscalation('x (HTTP 403)', 'twin/twin-1', 'main');
    expect(e.options.map((o) => o.label)).toEqual([
      'もう一度試す',
      '方針を書いて指示する',
    ]);
    expect(e.recommended).toBe(1);
    expect(JSON.stringify(e)).not.toMatch(/手で|GitHub の画面|pull\/new/);
  });
});

describe('prRetryRequested', () => {
  const c = (id: number, body: string, byTwin = false): TicketComment =>
    ({
      id,
      body,
      author: 'me',
      createdAt: `2026-12-01T00:00:${String(id).padStart(2, '0')}Z`,
      byTwin,
      url: `u#${id}`,
      marker: body.startsWith('<!-- twin:')
        ? {
            kind: /^<!-- twin:(\w+)/.exec(body)![1]!,
            attrs: Object.fromEntries(
              [...body.matchAll(/(\w+)=(\S+)/g)].map((m) => [
                m[1]!,
                m[2]!.replace(/-->$/, ''),
              ]),
            ),
          }
        : undefined,
    }) as unknown as TicketComment;
  const stage = (outcome: string) =>
    c(
      1,
      `<!-- twin:stage stage=implementation run=r1 outcome=${outcome} -->\n実装`,
      true,
    );
  const ask = c(
    2,
    escalationComment('e-1', 'pr_failed', prFailedEscalation('x', 'b', 'main')),
    true,
  );

  it('実装が advance で終わったあとの pr_failed に「もう一度試す」と答えたときだけ true', () => {
    expect(
      prRetryRequested([stage('advance'), ask, c(3, '1. もう一度試す')], 'me'),
    ).toBe(true);
    expect(
      prRetryRequested(
        [stage('advance'), ask, c(3, '2. 方針を書いて指示する\nx')],
        'me',
      ),
    ).toBe(false);
    expect(prRetryRequested([stage('advance'), ask], 'me')).toBe(false);
    expect(
      prRetryRequested([stage('escalate'), ask, c(3, '1. もう一度試す')], 'me'),
    ).toBe(false);
  });
});

describe('recoverBlocker', () => {
  const t = (over: Partial<Ticket> = {}): Ticket =>
    ({
      id: 'me/app#1',
      repo: 'me/app',
      number: 1,
      author: 'me',
      state: 'open',
      needsHuman: true,
      stage: 'implementation',
      ...over,
    }) as Ticket;
  it('実装の段階で返答待ちの、本人の Issue だけ受ける', () => {
    expect(recoverBlocker(t(), 'me')).toBeUndefined();
    expect(recoverBlocker(t({ author: 'mallory' }), 'me')).toMatch(/本人/);
    expect(recoverBlocker(t({ state: 'closed' }), 'me')).toMatch(/閉じて/);
    expect(recoverBlocker(t({ needsHuman: false }), 'me')).toMatch(
      /返答待ちではありません/,
    );
    expect(recoverBlocker(t({ stage: 'review' }), 'me')).toMatch(/実装の段階/);
  });
});
