import fs from 'node:fs';
import { advance, approve, scriptedAgent } from './helpers';
import { KeyedLock } from '../src/core/keyed-lock';
import { expect, it, vi } from 'vitest';
import { landingEnv, labelsOf } from './landing-env';
import { retryTransient, type GhApi } from '../src/core/tracker';
import type { RunEvent } from '../src/shared/types';

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: () => {
    throw new Error('本物のモデルは禁止');
  },
}));

const env = landingEnv();
it.each(['ci', 'dark', 'supervised'] as const)(
  '着地のチェック中の停止はマージも自動再開もしない（%s）',
  async (mode) => {
    env.setAutonomy(mode === 'supervised' ? mode : 'dark');
    const g = env.atLanding();
    g.openPull();
    if (mode === 'supervised') {
      expect(await env.run(g.gh)).toBe('escalated');
      env.answer(g, '1. マージする');
    }
    if (mode === 'ci')
      g.checkRuns[0] = { status: 'in_progress', conclusion: null };
    const ac = new AbortController();
    let landing = false;
    const gh: GhApi = async (m, p, b) => {
      if (p.includes('/files')) landing = true;
      if (landing && p.includes('check-runs')) ac.abort();
      return g.gh(m, p, b);
    };
    const result = await env.run(gh, undefined, undefined, [], {
      signal: ac.signal,
    });
    expect({ result, merges: g.merges.length }).toEqual({
      result: 'canceled',
      merges: 0,
    });
  },
);
it('ready 後の待ちを中断する', async () => {
  env.setAutonomy('dark');
  const g = env.atLanding();
  g.openPull({ draft: true });
  const ac = new AbortController();
  const result = await env.run(g.gh, undefined, undefined, [], {
    signal: ac.signal,
    sleep: async () => {
      ac.abort();
      await new Promise(() => {});
    },
  });
  expect(result).toBe('canceled');
  expect(g.merges).toHaveLength(0);
}, 1500);
it.each([true, false])(
  'マージの送信後ならマージ済みと伝え、追加の投稿と片付けをしない（応答喪失 %s）',
  async (lost) => {
    env.setAutonomy('dark');
    const g = env.atLanding();
    g.openPull();
    const ac = new AbortController();
    const gh: GhApi = async (m, p, b) => {
      const response = await g.gh(m, p, b);
      if (p.endsWith('/merge')) {
        ac.abort();
        if (lost) throw new Error('HTTP 502');
      }
      return response;
    };
    const events: RunEvent[] = [];
    const exec = env.exec();
    expect(
      await env.run(gh, undefined, exec.exec, events, { signal: ac.signal }),
    ).toBe('done');
    expect(g.merges).toHaveLength(1);
    expect(
      events.some((e) => e.kind === 'done' && e.text.includes('マージ')),
    ).toBe(true);
    expect(g.comments.some((c) => c.body.includes('twin:merged'))).toBe(false);
    expect(exec.calls.some((line) => line.startsWith('hop rm'))).toBe(false);
  },
);

it('merge.verify の中止を確認失敗にしない', async () => {
  env.setAutonomy('dark');
  const g = env.atLanding();
  g.openPull();
  const ac = new AbortController();
  const events: RunEvent[] = [];
  const ex = env.exec({ workflow: '---\nmerge:\n  verify: "true"\n---\n' });
  const result = await env.run(g.gh, undefined, ex.exec, events, {
    signal: ac.signal,
    sandboxSpawn: async (_, args) => {
      if (args.includes('/usr/bin/true')) return '';
      ac.abort();
      throw new Error('stop');
    },
  });
  expect(result).toBe('canceled');
  expect(
    ex.calls.some((line) => line.startsWith('git worktree remove --force ')),
  ).toBe(true);
  expect(fs.readdirSync(env.home.file('state/verify'))).toEqual([]);
  expect(events.some((e) => e.text.includes('確認が失敗'))).toBe(false);
  expect(g.comments.some((c) => c.body.includes('twin:escalation'))).toBe(
    false,
  );
  expect(g.merges).toHaveLength(0);
});

it('マージ後にラベルを読み直す間の停止では、ラベルを書き換えず完了を返す', async () => {
  env.setAutonomy('dark');
  const g = env.atLanding();
  g.openPull();
  const ac = new AbortController();
  const writes: string[] = [];
  const gh: GhApi = async (m, p, b) => {
    if (g.merges.length && m === 'GET' && p.endsWith('/issues/1')) ac.abort();
    if (ac.signal.aborted && m !== 'GET') writes.push(p);
    return g.gh(m, p, b);
  };
  expect(
    await env.run(gh, undefined, undefined, [], { signal: ac.signal }),
  ).toBe('done');
  expect(ac.signal.aborted).toBe(true);
  expect(writes).toEqual([]);
});

it('コンフリクトのベースを読んでいる間に止めたら、fetch もコメントもしない', async () => {
  env.setAutonomy('dark');
  const g = env.atLanding();
  g.openPull({ mergeable: false });
  const ac = new AbortController();
  const exec = env.exec();
  const gh: GhApi = async (m, p, b) => {
    if (p.endsWith('/branches/main')) ac.abort();
    return g.gh(m, p, b);
  };
  expect(
    await env.run(gh, undefined, exec.exec, [], { signal: ac.signal }),
  ).toBe('canceled');
  expect(g.comments.some((c) => c.body.includes('twin:conflict'))).toBe(false);
  expect(exec.calls).not.toContain('git fetch origin main');
});
it.each(['dark', 'supervised'] as const)(
  '投稿中に止めても段階か確認待ちまで反映する（%s）',
  async (mode) => {
    env.setAutonomy(mode);
    const g = env.atLanding();
    g.openPull({ mergeable: mode === 'supervised' });
    const ac = new AbortController();
    const gh: GhApi = async (m, p, b) => {
      const r = await g.gh(m, p, b);
      if (m === 'POST' && p.endsWith('/comments')) ac.abort();
      return r;
    };
    expect(
      await env.run(gh, undefined, undefined, [], { signal: ac.signal }),
    ).toBe('canceled');
    expect(labelsOf(g)).toContain(
      mode === 'dark' ? 'twin:implementation' : 'twin:needs-human',
    );
    const next = scriptedAgent([]);
    if (mode === 'supervised') {
      expect(await env.run(g.gh, next.agent)).toBe('waiting');
      expect(next.calls).toHaveLength(0);
      expect(
        g.comments.filter((c) => c.body.startsWith('<!-- twin:escalation')),
      ).toHaveLength(1);
    } else {
      await env.run(g.gh, next.agent);
      expect(next.calls.length).toBeGreaterThan(0);
    }
  },
);

it('接続前に失敗したマージの再送待ちを中断する', async () => {
  env.setAutonomy('dark');
  const g = env.atLanding();
  g.openPull();
  const ac = new AbortController();
  let tries = 0;
  const gh = retryTransient(
    async (m, p, b) => {
      if (p.endsWith('/merge') && tries++ === 0) {
        setTimeout(() => ac.abort(), 5);
        throw new Error('dial tcp: no such host');
      }
      return g.gh(m, p, b);
    },
    [30000],
  );
  const result = await env.run(gh, undefined, undefined, [], {
    signal: ac.signal,
  });
  expect({ result, tries, merges: g.merges.length }).toEqual({
    result: 'canceled',
    tries: 1,
    merges: 0,
  });
}, 2000);

it('送信後に止めて結果も読めない場合は PR 番号と確認方法を出す', async () => {
  env.setAutonomy('dark');
  const g = env.atLanding();
  g.openPull();
  const ac = new AbortController();
  const events: RunEvent[] = [];
  const gh: GhApi = async (m, p, b) => {
    if (ac.signal.aborted && m === 'GET') throw new Error('HTTP 500');
    if (p.endsWith('/merge')) ac.abort();
    return g.gh(m, p, b);
  };
  expect(
    await env.run(gh, undefined, undefined, events, { signal: ac.signal }),
  ).toBe('failed');
  expect(events.findLast((e) => e.kind === 'error')?.text).toMatch(
    /PR #7.*マージされている可能性があります。GitHub で確かめてください/,
  );
});

it('draft のチェックを読み終えた直後に止めたら ready にしない', async () => {
  env.setAutonomy('dark');
  const g = env.atLanding();
  g.openPull({ draft: true });
  const ac = new AbortController();
  const ex = env.exec();
  let files = false;
  const gh: GhApi = async (m, p, b) => {
    if (p.includes('/files')) files = true;
    if (files && p.includes('check-runs')) ac.abort();
    return g.gh(m, p, b);
  };
  expect(await env.run(gh, undefined, ex.exec, [], { signal: ac.signal })).toBe(
    'canceled',
  );
  expect(ex.calls.some((line) => line.startsWith('gh pr ready'))).toBe(false);
});
it('送信後に止め、別のコミットがマージされていたら完了にしない', async () => {
  env.setAutonomy('dark');
  const g = env.atLanding();
  const pull = g.openPull();
  const ac = new AbortController();
  const gh: GhApi = async (m, p, b) => {
    const result = await g.gh(m, p, b);
    if (p.endsWith('/merge')) {
      pull.head.sha = 'f'.repeat(40);
      ac.abort();
    }
    return result;
  };
  expect(
    await env.run(gh, undefined, undefined, [], { signal: ac.signal }),
  ).toBe('failed');
  expect(g.merges).toHaveLength(1);
});
it('マージ後に git の鍵を取った瞬間に止めたら hop rm を始めない', async () => {
  env.setAutonomy('dark');
  const g = env.atLanding();
  g.openPull();
  const ac = new AbortController();
  const ex = env.exec();
  class StopAtCleanup extends KeyedLock {
    override run<T>(key: string, fn: () => Promise<T>, signal?: AbortSignal) {
      return super.run(
        key,
        () => {
          if (key.startsWith('git:') && g.merges.length) ac.abort();
          return fn();
        },
        signal,
      );
    }
  }
  expect(
    await env.run(g.gh, undefined, ex.exec, [], {
      signal: ac.signal,
      locks: new StopAtCleanup(),
    }),
  ).toBe('done');
  expect(ac.signal.aborted).toBe(true);
  expect(ex.calls.some((line) => line.startsWith('hop rm'))).toBe(false);
});

it.each([true, false])(
  '最後の接続失敗と GitHub 側の接続エラーを区別する（送信済み %s）',
  async (sent) => {
    env.setAutonomy('dark');
    const g = env.atLanding();
    g.openPull();
    const ac = new AbortController();
    let reads = 0;
    const gh = retryTransient(
      async (m, p, b) => {
        if (p.endsWith('/merge')) {
          ac.abort();
          if (!sent) throw new Error('dial tcp: no such host');
          await g.gh(m, p, b);
          throw new Error('HTTP 502: upstream dial tcp: connection refused');
        }
        if (ac.signal.aborted && p.endsWith('/pulls/7')) reads++;
        return g.gh(m, p, b);
      },
      sent ? [1] : [],
    );
    expect(
      await env.run(gh, undefined, undefined, [], { signal: ac.signal }),
    ).toBe(sent ? 'done' : 'canceled');
    expect(reads).toBe(sent ? 1 : 0);
  },
);

it.each([
  ['差し戻し', 'review', /^<!-- twin:review .*verdict=revise/],
  ['前の段階に戻る', 'implementation', /^<!-- twin:stage .*outcome=back/],
  ['判断の記録', 'implementation', /^<!-- twin:stage .*outcome=advance/],
] as const)(
  '投稿中に止めても、投稿に続く処理まで終え、次の実行が同じ段階をやり直さない（%s）',
  async (kind, start, posting) => {
    env.setAutonomy('dark');
    const g = env.gitHub();
    g.issue.labels = ['twin', 'twin:kind/bug', `twin:${start}`].map((name) => ({
      name,
    }));
    g.state.branchAhead = 1;
    g.openPull();
    const ac = new AbortController();
    const gh: GhApi = async (m, p, b) => {
      const body = (b as { body?: string } | undefined)?.body ?? '';
      if (m === 'POST' && posting.test(body)) ac.abort();
      return g.gh(m, p, b);
    };
    const { agent } = scriptedAgent([
      kind === '前の段階に戻る'
        ? { summary_markdown: '戻る', outcome: 'back', back_to: 'problem' }
        : advance(
            start,
            kind === '判断の記録'
              ? {
                  decision: {
                    title: '方式',
                    chosen: 'A',
                    reason: '理由',
                    alternatives: [{ title: 'B', rejected_reason: '遅い' }],
                    confidence: 'high',
                    reversible: true,
                    notable: true,
                  },
                }
              : {},
          ),
      ...(kind === '差し戻し'
        ? [{ ...approve, verdict: 'revise', findings_markdown: '直す' }]
        : []),
    ]);
    expect(await env.run(gh, agent, undefined, [], { signal: ac.signal })).toBe(
      'canceled',
    );
    if (kind === '判断の記録')
      expect(
        g.comments.filter((c) => c.body.startsWith('<!-- twin:decision')),
      ).toHaveLength(1);
    else
      expect(labelsOf(g)).toContain(
        kind === '差し戻し' ? 'twin:implementation' : 'twin:problem',
      );
  },
);
