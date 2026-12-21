import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { reviewSchema, reviewerPrompt } from '../src/core/prompts';
import { saveReviewGroups } from '../src/core/review-groups';
import { advance, approve, scriptedAgent } from './helpers';
import { landingEnv } from './landing-env';

const env = landingEnv();

const atReview = () => {
  env.setAutonomy('supervised');
  const g = env.gitHub();
  g.issue.labels = [
    { name: 'twin' },
    { name: 'twin:kind/bug' },
    { name: 'twin:implementation' },
  ];
  g.openPull();
  return g;
};

const withGroups = (review_groups: unknown) =>
  Array.from({ length: 10 }, () => (o: { schema?: any }) => ({
    output: o.schema?.properties?.verdict
      ? { ...approve, review_groups }
      : advance('x'),
  }));

describe('review_groups の保存', () => {
  it('⑤ のレビュアーが書いたグループを、承認の記録のそばの state に、形を直して保存する', async () => {
    const g = atReview();
    const { agent } = scriptedAgent(
      withGroups([
        { title: '認証', summary: '入口を守る。', files: ['src/a.ts'] },
        { title: '', summary: '壊れた要素', files: ['x'] },
      ]),
    );
    await env.run(g.gh, agent, env.exec().exec);
    const stored = env.home.readJsonl<{
      ticket: string;
      groups: unknown;
      head?: string;
    }>('state/review-groups.jsonl');
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      ticket: 'me/app#1',
      groups: [{ title: '認証', summary: '入口を守る。', files: ['src/a.ts'] }],
    });
    expect(stored[0]!.head).toBeTruthy();
  });

  it('グループは公開の GitHub コメントには書かない', async () => {
    const g = atReview();
    const { agent } = scriptedAgent(
      withGroups([
        { title: '秘密のまとまり名', summary: '要約です。', files: ['a'] },
      ]),
    );
    await env.run(g.gh, agent, env.exec().exec);
    expect(g.comments.length).toBeGreaterThan(0);
    expect(g.comments.some((c) => c.body.includes('秘密のまとまり名'))).toBe(
      false,
    );
    expect(g.comments.some((c) => c.body.includes('要約です。'))).toBe(false);
  });

  it('形が壊れていても、レビューは失敗にせず、空のグループを残す', async () => {
    const g = atReview();
    const { agent } = scriptedAgent(withGroups('これは配列ではない'));
    const status = await env.run(g.gh, agent, env.exec().exec);
    expect(status).toBe('escalated'); // 承認のあと、マージの確認で止まる（失敗ではない）
    expect(
      env.home.readJsonl<{ groups: unknown }>('state/review-groups.jsonl')[0],
    ).toMatchObject({ groups: [] });
  });
});

describe('レビュアーへの指示とスキーマ', () => {
  const base = {
    ticket: { id: 'me/app#1', title: 't', body: 'b' } as never,
    comments: [],
    workspace: '/w',
    baseBranch: 'main',
  };

  it('⑤ だけ、review_groups を書くよう求める（読み上げられる短い日本語、全ファイルをちょうど 1 グループ）', () => {
    const review = reviewerPrompt({ ...base, gate: 'review' });
    expect(review).toContain('review_groups');
    expect(review).toContain('ちょうど 1 つ');
    expect(reviewerPrompt({ ...base, gate: 'selection' })).not.toContain(
      'review_groups',
    );
    expect(
      (reviewSchema('review').properties as Record<string, unknown>)
        .review_groups,
    ).toBeDefined();
    expect(reviewSchema('review').required).not.toContain('review_groups');
    // 形の検証は parseReviewGroups だけ。スキーマが厳しいと、壊れた要素でレビューのステージごと失敗する
    const items = (reviewSchema('review').properties as Record<string, any>)
      .review_groups.items;
    expect(items.properties.files).toBeDefined();
    expect(items).not.toHaveProperty('required');
    expect(items).not.toHaveProperty('additionalProperties');
    expect(
      (reviewSchema('selection').properties as Record<string, unknown>)
        .review_groups,
    ).toBeUndefined();
  });
});

describe('state/review-groups.jsonl は、チケットごとに最新の 1 行だけ', () => {
  const rec = (ticket: string, commentId: number) => ({
    ticket,
    commentId,
    head: `h${commentId}`,
    groups: [{ title: `t${commentId}`, summary: '', files: ['a'] }],
  });

  it('同じチケットのレビューをやり直すと置き換え、ほかのチケットは残す。0600 で、一時ファイルは残さない', () => {
    saveReviewGroups(env.home, rec('me/app#1', 1));
    saveReviewGroups(env.home, rec('me/app#2', 2));
    saveReviewGroups(env.home, rec('me/app#1', 3));
    const stored = env.home.readJsonl<{ ticket: string; commentId: number }>(
      'state/review-groups.jsonl',
    );
    expect(stored.map((r) => [r.ticket, r.commentId])).toEqual([
      ['me/app#2', 2],
      ['me/app#1', 3],
    ]);
    const file = env.home.file('state/review-groups.jsonl');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.existsSync(`${file}.tmp`)).toBe(false);
  });

  it('形の違う行は、書き直すときに捨てる', () => {
    fs.writeFileSync(
      env.home.file('state/review-groups.jsonl'),
      'null\n{"ticket":5}\n',
    );
    saveReviewGroups(env.home, rec('me/app#1', 1));
    expect(env.home.readJsonl('state/review-groups.jsonl')).toHaveLength(1);
  });
});

describe('仕様のゲートのレビュアー（gate spec）', () => {
  const base = {
    ticket: { id: 'me/app#1', title: 't', body: 'b' } as never,
    comments: [],
    workspace: '/w',
    baseBranch: 'main',
  };

  it('受け入れ基準が判定できる形か、タスクが基準を覆うかを見て、迷えば本人に聞くよう求める', () => {
    const p = reviewerPrompt({ ...base, gate: 'spec' });
    expect(p).toContain('仕様の判定');
    expect(p).toContain('迷えば');
    expect(p).toContain('escalate');
    expect(p).toContain('profile');
    expect(p).not.toContain('review_groups');
  });

  it('判定は approve / revise / escalate だけ（選び直しは無い）。review_groups も人が見るべきかも求めない', () => {
    const s = reviewSchema('spec');
    expect((s.properties as Record<string, any>).verdict.enum).toEqual([
      'approve',
      'revise',
      'escalate',
    ]);
    expect(s.required).toEqual(['verdict', 'findings_markdown']);
  });
});

describe('⑤ の受け入れ基準の照合', () => {
  const base = {
    ticket: { id: 'me/app#1', title: 't', body: 'b' } as never,
    comments: [],
    workspace: '/w',
    baseBranch: 'main',
  };
  const spec = {
    acceptance_criteria: [
      {
        id: 'AC-1',
        condition: 'Given A, When B, Then C',
        verification: 'pnpm test',
      },
    ],
    tasks: [],
  };

  it('承認済みの仕様があるときだけ、基準ごとの判定（acceptance）を求める', () => {
    expect(reviewSchema('review').required).not.toContain('acceptance');
    const s = reviewSchema('review', true);
    expect(s.required).toContain('acceptance');
    const items = (s.properties as Record<string, any>).acceptance.items;
    expect(items.properties.result.enum).toEqual([
      'met',
      'not_met',
      'unverifiable',
    ]);
    expect(reviewerPrompt({ ...base, gate: 'review', spec })).toContain('AC-1');
    expect(reviewerPrompt({ ...base, gate: 'review' })).not.toContain(
      'acceptance',
    );
  });
});
