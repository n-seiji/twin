import { describe, expect, it } from 'vitest';
import { reviewSchema, reviewerPrompt } from '../src/core/prompts';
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
