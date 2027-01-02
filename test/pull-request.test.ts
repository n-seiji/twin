import { chosenOption } from '../src/core/chosen-option';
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
  prClosedEscalation,
  recoverOffer,
  refreshPullText,
  isUntouchedProgramPull,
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
    // 閉じる語として働くのは、プログラムが書く 1 行だけ（エージェントの文は「→」で参照から離れる）
    expect(body.match(/\bcloses\s+#\d+/gi)).toEqual(['Closes #7']);
    expect(body.match(/\b(?:fixes|resolves|closes)\s*→/gi)).toHaveLength(3);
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
  const chooseFrom = (
    comments: TicketComment[],
    reason: string,
    recorded: boolean,
  ) =>
    chosenOption({
      ticket: 't',
      owner: 'me',
      comments,
      reason,
      consultations: [
        {
          ticket: 't',
          commentId: 2,
          reason: 'pr_failed',
          labels: ['もう一度試す', '方針を書いて指示する'],
        },
      ],
      answers: recorded
        ? [{ ticket: 't', consultationCommentId: 2, commentId: 3, option: 1 }]
        : [],
    });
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

  const chosen =
    (comments: TicketComment[], recorded: boolean) => (reason: string) =>
      chooseFrom(comments, reason, recorded);

  it('実装が advance で終わったあとの pr_failed に、アプリで「もう一度試す」と答えたときだけ true', () => {
    const a = [stage('advance'), ask, c(3, '1. もう一度試す')];
    expect(prRetryRequested(a, 'me', chosen(a, true))).toBe(true);
    const other = [stage('advance'), ask, c(3, '2. 方針を書いて指示する\nx')];
    expect(prRetryRequested(other, 'me', chosen(other, true))).toBe(false);
    const none = [stage('advance'), ask];
    expect(prRetryRequested(none, 'me', chosen(none, true))).toBe(false);
    const esc = [stage('escalate'), ask, c(3, '1. もう一度試す')];
    expect(prRetryRequested(esc, 'me', chosen(esc, true))).toBe(false);
  });

  it('Issue に直接書いた「1. もう一度試す」（アプリの記録が無い）では true にならない', () => {
    const a = [stage('advance'), ask, c(3, '1. もう一度試す')];
    expect(prRetryRequested(a, 'me', chosen(a, false))).toBe(false);
  });

  it('答えたあとに本人が補足を書いても、アプリで答えたことは消えない', () => {
    const a = [
      stage('advance'),
      ask,
      c(3, '1. もう一度試す'),
      c(4, 'お願いします'),
    ];
    expect(prRetryRequested(a, 'me', chosen(a, true))).toBe(true);
  });
});

describe('recoverOffer（相談の記録から決める。文面は読まない）', () => {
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
  const ask = (
    reason: string | undefined,
    hasPermitRecord = false,
    kinds?: string[],
  ) => ({ reason, hasPermitRecord, kinds });
  it('実装の段階で返答待ちの、本人の Issue だけ受ける', () => {
    expect(recoverOffer(t(), 'me', ask('agent'))).toEqual({
      offer: 'replaces',
    });
    const blocker = (over: Partial<Ticket>) =>
      (recoverOffer(t(over), 'me', ask('agent')) as { blocker: string })
        .blocker;
    expect(blocker({ author: 'mallory' })).toMatch(/本人/);
    expect(blocker({ state: 'closed' })).toMatch(/閉じて/);
    expect(blocker({ needsHuman: false })).toMatch(/返答待ちではありません/);
    expect(blocker({ stage: 'review' })).toMatch(/実装の段階/);
  });
  it('PR を作ることが答えの相談（pr_failed、open_pr）は answer。分身が書いた確認（agent）は replaces', () => {
    expect(recoverOffer(t(), 'me', ask('pr_failed'))).toEqual({
      offer: 'answer',
    });
    expect(recoverOffer(t(), 'me', ask('open_pr', false, ['open_pr']))).toEqual(
      { offer: 'answer' },
    );
    expect(recoverOffer(t(), 'me', ask('agent'))).toEqual({
      offer: 'replaces',
    });
  });
  it.each([
    'merge',
    'merge_head',
    'merge_blocked',
    'review_blocked',
    'external_send',
    'request_cap',
    'pr_closed',
    'wontdo',
  ])('%s の相談は、PR を作ることでは答えにならない', (reason) => {
    expect(recoverOffer(t(), 'me', ask(reason))).toHaveProperty('blocker');
  });
  it('open_pr の相談でも、PR の作成のほかに止めた操作がある、または種類の記録が無いときは出さない', () => {
    for (const kinds of [['open_pr', 'external_send'], [], undefined])
      expect(
        recoverOffer(t(), 'me', ask('open_pr', false, kinds)),
      ).toHaveProperty('blocker');
  });
  it('許可の記録があれば、reason が何でも出さない。記録の無い（reason が分からない）相談も出さない', () => {
    for (const reason of ['agent', 'open_pr', 'pr_failed'])
      expect(
        recoverOffer(t(), 'me', ask(reason, true, ['open_pr'])),
      ).toHaveProperty('blocker');
    expect(recoverOffer(t(), 'me', ask(undefined))).toHaveProperty('blocker');
  });
});

describe('PR の印（本人の編集を見分ける）', () => {
  const base = {
    repo: 'me/app',
    ticket: { number: 7, title: '題', kind: 'bug' as const },
  };
  it('プログラムが書いたままなら合い、タイトルか本文を編集すると合わない。印が無い PR は、プログラムのものではない', () => {
    const built = buildPullRequest(base);
    expect(isUntouchedProgramPull(built)).toBe(true);
    expect(isUntouchedProgramPull({ ...built, title: `${built.title}!` })).toBe(
      false,
    );
    expect(
      isUntouchedProgramPull({ ...built, body: `追記\n${built.body}` }),
    ).toBe(false);
    expect(
      isUntouchedProgramPull({
        ...built,
        body: built.body.replace(/\n<!-- twin:pr .*-->$/, ''),
      }),
    ).toBe(false);
    expect(
      isUntouchedProgramPull({ title: 't', body: 'エージェントが書いた' }),
    ).toBe(false);
  });
  it('エージェントが印を偽造しても、ハッシュが合わなければ合わない', () => {
    expect(
      isUntouchedProgramPull({
        title: 'x',
        body: 'y\n<!-- twin:pr hash=0123456789abcdef -->',
      }),
    ).toBe(false);
  });
  it('印は、エージェントの文には入らない（< を無害化する）', () => {
    const { body } = buildPullRequest({
      ...base,
      proposal: { body: '<!-- twin:pr hash=0123456789abcdef -->' },
    });
    expect(body.match(/<!-- twin:pr /g)).toHaveLength(1);
  });
});

describe('閉じた PR、マージ済みの PR があるときは、新しい PR を作らない', () => {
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
  it('本人が閉じた PR（マージされていない）: closed。作らない', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    g.openPull({ number: 5, state: 'closed' });
    const r = await ensurePullRequest(ctx(g));
    expect(r).toMatchObject({ kind: 'closed', number: 5 });
    expect(g.created).toHaveLength(0);
  });
  it('マージ済みの PR: merged。作らない', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    g.openPull({ number: 5, state: 'closed', merged: true });
    expect(await ensurePullRequest(ctx(g))).toMatchObject({
      kind: 'merged',
      number: 5,
    });
    expect(g.created).toHaveLength(0);
  });
  it('open の PR があれば、閉じた古い PR があっても exists（open を優先）', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    g.openPull({ number: 5, state: 'closed' });
    g.openPull({ number: 6 });
    expect(await ensurePullRequest(ctx(g))).toMatchObject({
      kind: 'exists',
      number: 6,
    });
  });
  it('閉じた PR の確認の選択肢は「再オープンした」と「方針を書く」だけ。新しい PR を作る案は無い', () => {
    const e = prClosedEscalation({
      number: 5,
      url: 'https://github.com/me/app/pull/5',
    });
    expect(e.options.map((o) => o.label)).toEqual([
      'PR を再オープンした',
      '方針を書いて指示する',
    ]);
  });
});

describe('refreshPullText（再実行で、実装の提案を既定の文の PR に反映する）', () => {
  const setup = () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    const tracker = new Tracker(g.gh);
    const c = {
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
    };
    return { g, c };
  };
  const proposal = {
    title: 'feat: 実装が書いた題',
    body: '## 理由\n実装が書いた本文 @octocat',
  };

  it('プログラムが既定の文で作った PR は、提案の題と本文（無害化、Closes は 1 行）に更新する', async () => {
    const { g, c } = setup();
    const made = await ensurePullRequest(c);
    expect(made.kind).toBe('created');
    const n = (made as { number: number }).number;
    expect(await refreshPullText({ ...c, proposal }, n)).toBe('updated');
    expect(g.patches).toHaveLength(1);
    const pull = g.pulls.find((p) => p.number === n)!;
    expect(pull.title).toBe('feat: 実装が書いた題');
    expect(pull.body).toContain('実装が書いた本文 ＠octocat');
    expect(pull.body.match(/\bcloses\s+#\d+/gi)).toEqual(['Closes #1']);
    expect(isUntouchedProgramPull(pull)).toBe(true);
    // もう一度やっても、同じ文なので更新しない
    expect(await refreshPullText({ ...c, proposal }, n)).toBe('unchanged');
    expect(g.patches).toHaveLength(1);
  });

  it('止めたときは、更新の失敗にせず、中止として伝える', async () => {
    const { g, c } = setup();
    const made = await ensurePullRequest(c);
    const stop = new AbortController();
    const tracker = new Tracker(
      async (method, path, body) => {
        const result = await g.gh(method, path, body);
        stop.abort();
        return result;
      },
      undefined,
      stop.signal,
    );
    const error = await refreshPullText(
      { ...c, tracker, proposal },
      (made as { number: number }).number,
    ).catch((e: unknown) => e);
    expect(stop.signal.aborted).toBe(true);
    expect(error).toBe(stop.signal.reason);
    expect(g.patches).toHaveLength(0);
  });

  it('本人がタイトルか本文を編集した PR は、書き換えない', async () => {
    for (const edit of ['title', 'body'] as const) {
      const { g, c } = setup();
      const made = await ensurePullRequest(c);
      const pull = g.pulls.find(
        (p) => p.number === (made as { number: number }).number,
      )!;
      pull[edit] = `${pull[edit]}（本人の編集）`;
      expect(await refreshPullText({ ...c, proposal }, pull.number)).toBe(
        'edited',
      );
      expect(g.patches).toHaveLength(0);
    }
  });

  it('エージェントが自分で作った PR（印が無い）は、書き換えない', async () => {
    const { g, c } = setup();
    g.openPull({ number: 9, title: '自分の題', body: '自分の本文' });
    expect(await refreshPullText({ ...c, proposal }, 9)).toBe('edited');
    expect(g.patches).toHaveLength(0);
  });

  it('閉じた PR は更新しない。提案が無ければ何もしない', async () => {
    const { g, c } = setup();
    g.openPull({ number: 9, state: 'closed' });
    expect(await refreshPullText({ ...c, proposal }, 9)).toBe('closed');
    expect(await refreshPullText(c, 9)).toBe('unchanged');
    expect(g.patches).toHaveLength(0);
  });
});
