import { describe, expect, it } from 'vitest';
import { advance, approve, scriptedAgent } from './helpers';
import { labelsOf as labels, landingEnv, lastBody } from './landing-env';

const env = landingEnv();

/** どのステージでも、先へ進める出力（レビュアーは承認） */
const many = () =>
  Array.from({ length: 40 }, () => (o: { schema?: any }) => ({
    output: o.schema?.properties?.verdict ? approve : advance('x'),
  }));

describe('I-2: コミットしていない変更で、実装とレビューを行き来し続けない', () => {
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

  it('1 回目は実装に戻して片付けさせ、2 回目は本人に聞く（パスと 3 つの選択肢つき）', async () => {
    const g = atReview();
    const { agent, calls } = scriptedAgent(many());
    const ex = env.exec({ dirty: '?? test-results/shot.png\n' });
    expect(await env.run(g.gh, agent, ex.exec)).toBe('escalated');
    // 2 回ともレビューのステージのリードが動き、2 回目のレビュー前の確認で聞く
    expect(calls).toHaveLength(4);
    expect(labels(g)).toContain('twin:needs-human');
    const body = lastBody(g);
    expect(body).toContain('reason=review_blocked');
    expect(body).toContain('test-results/shot.png');
    expect(body).toContain('1. 分身に片付けさせる（もう一度）');
    expect(body).toContain('2. 自分で片付けてから続ける');
    expect(body).toContain('3. 方針を書く');
  });

  it('1 回目で片付いていれば、聞かずにレビューへ進む', async () => {
    const g = atReview();
    const { agent } = scriptedAgent(many());
    const base = env.exec().exec;
    let statuses = 0;
    const status = await env.run(g.gh, agent, async (cmd, args, opts) => {
      if (cmd === 'git' && args.includes('--porcelain'))
        return statuses++ === 0 ? '?? scratch.txt\n' : '';
      return base(cmd, args, opts);
    });
    // レビューを通り、結果共有のあと、マージの確認（supervised）で止まる
    expect(status).toBe('escalated');
    expect(
      g.comments.some((c) => c.body.includes('reason=review_blocked')),
    ).toBe(false);
    expect(lastBody(g)).toContain('reason=merge ');
  });
});
