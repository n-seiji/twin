import { describe, expect, it } from 'vitest';
import { stageComment } from '../src/core/prompts';
import type { Stage } from '../src/shared/types';
import { advance, approve, scriptedAgent, type Script } from './helpers';
import { labelsOf, landingEnv } from './landing-env';

/**
 * 相談への返信が「ある」ことではなく、本人が選んだ選択肢で、次の実行が動くことを確かめる。
 * 選んだ選択肢は、アプリの記録（answers.jsonl の option）か、返信の 1 行目が記録した文面に一致したときだけ読む
 */

const env = landingEnv();
const asks = (g: ReturnType<typeof env.gitHub>, reason: string) =>
  g.comments.filter((c) => c.body.includes(`reason=${reason} `)).length;
const back = (to: Stage): Script =>
  advance('変更が要る', { outcome: 'back', back_to: to });
const always = (s: Script): Script[] => Array.from({ length: 6 }, () => s);

describe('investigation_widen: 「機能として進める」を選んだときだけ、調査を機能に広げる', () => {
  const asked = async () => {
    env.setAutonomy('supervised');
    const g = env.gitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/investigation' },
      { name: 'twin:problem' },
    ];
    expect(
      await env.run(g.gh, scriptedAgent([back('implementation')]).agent),
    ).toBe('escalated');
    expect(asks(g, 'investigation_widen')).toBe(1);
    return g;
  };
  const widened = (g: ReturnType<typeof env.gitHub>) =>
    g.labelHistory.flat().includes('twin:kind/feature') ||
    labelsOf(g).includes('twin:kind/feature');

  it('アプリで「機能として進める」を選ぶと、広げる', async () => {
    const g = await asked();
    env.answerOption(g, 1, '1. 機能として進める');
    await env.run(g.gh, scriptedAgent(always(back('implementation'))).agent);
    expect(labelsOf(g)).toContain('twin:kind/feature');
    expect(labelsOf(g)).toContain('twin:implementation');
  });

  it('「報告だけで終える」を選ぶと、広げず、聞き直さず、報告に進んで終わる', async () => {
    const g = await asked();
    env.answerOption(g, 2, '2. 報告だけで終える');
    const { agent, calls } = scriptedAgent([advance('報告')]);
    expect(await env.run(g.gh, agent)).toBe('done');
    expect(widened(g)).toBe(false);
    expect(calls[0]!.prompt).toContain('今のステージ: ⑥ 結果共有');
    expect(asks(g, 'investigation_widen')).toBe(1);
  });

  it('広げたあとで種類を調査に戻して、また実装へ戻ると言われたら、前の答えでは広げず、もう一度聞く', async () => {
    const g = await asked();
    env.answerOption(g, 1, '1. 機能として進める');
    await env.run(g.gh, scriptedAgent(always(back('implementation'))).agent);
    expect(widened(g)).toBe(true);
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/investigation' },
      { name: 'twin:problem' },
    ];
    expect(
      await env.run(g.gh, scriptedAgent([back('implementation')]).agent),
    ).toBe('escalated');
    expect(asks(g, 'investigation_widen')).toBe(2);
    expect(labelsOf(g)).not.toContain('twin:kind/feature');
  });

  it('「報告だけで終える」と答えたあと、結果共有のリードが実装に戻ると言っても、聞き直さず、報告を完了する', async () => {
    const g = await asked();
    env.answerOption(g, 2, '2. 報告だけで終える');
    const { agent, calls } = scriptedAgent([back('implementation')]);
    expect(await env.run(g.gh, agent)).toBe('done');
    expect(calls).toHaveLength(1);
    expect(asks(g, 'investigation_widen')).toBe(1);
    expect(widened(g)).toBe(false);
  });

  it('「報告だけで終える」と答えたあと、結果共有に進む前に落ちても、次の実行で結果共有に進む', async () => {
    const g = await asked();
    env.answerOption(g, 2, '2. 報告だけで終える');
    g.setWorkflow('---\nroutes: [broken\n---\n');
    await expect(env.run(g.gh, scriptedAgent([]).agent)).rejects.toThrow();
    g.setWorkflow(undefined);
    const { agent, calls } = scriptedAgent([advance('報告')]);
    expect(await env.run(g.gh, agent)).toBe('done');
    expect(calls[0]!.prompt).toContain('今のステージ: ⑥ 結果共有');
  });

  it('調査ではない種類のチケットでは、「報告だけで終える」の答えを読まない', async () => {
    const g = await asked();
    env.answerOption(g, 2, '2. 報告だけで終える');
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/feature' },
      { name: 'twin:problem' },
    ];
    const { agent, calls } = scriptedAgent([advance('課題')]);
    await env.run(g.gh, agent);
    expect(calls[0]!.prompt).not.toContain('今のステージ: ⑥ 結果共有');
  });

  it('Issue に直接書いた「2. 報告だけで終える」も、報告に進む（広げない側なので、アプリの記録は要らない）', async () => {
    const g = await asked();
    g.reply('2. 報告だけで終える');
    const { agent, calls } = scriptedAgent([advance('報告')]);
    expect(await env.run(g.gh, agent)).toBe('done');
    expect(widened(g)).toBe(false);
    expect(calls[0]!.prompt).toContain('今のステージ: ⑥ 結果共有');
  });

  it('文で「広げないで」と書いても、広げない。選択肢ではないので、もう一度聞く', async () => {
    const g = await asked();
    g.reply('機能として進めないで。報告だけでいい');
    await env.run(g.gh, scriptedAgent(always(back('implementation'))).agent);
    expect(widened(g)).toBe(false);
    expect(asks(g, 'investigation_widen')).toBe(2);
  });

  it('1 行目が選択肢に一致しない返信（「1 で。機能として進めて」）は、選んだことにならない', async () => {
    const g = await asked();
    g.reply('1 で。機能として進めて');
    await env.run(g.gh, scriptedAgent(always(back('implementation'))).agent);
    expect(widened(g)).toBe(false);
    expect(asks(g, 'investigation_widen')).toBe(2);
  });

  it('Issue に直接書いた「1. 機能として進める」は広げない（実行を伴う選択肢は、アプリの記録だけ。分身も本人の名前で書ける）', async () => {
    const g = await asked();
    g.reply('1. 機能として進める');
    await env.run(g.gh, scriptedAgent(always(back('implementation'))).agent);
    expect(widened(g)).toBe(false);
    expect(asks(g, 'investigation_widen')).toBe(2);
  });
});

describe('review_gap: 「変更を捨てて調査として報告する」を選んだときだけ、レビューを飛ばして進む', () => {
  const route = '---\nroutes:\n  bug: [problem, report, done]\n---\n';
  const asked = async () => {
    env.setAutonomy('supervised');
    const g = env.gitHub();
    g.setWorkflow(route);
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/bug' },
      { name: 'twin:implementation' },
    ];
    g.reply(stageComment('implementation', advance('実装した'), 'r1'));
    expect(await env.run(g.gh, scriptedAgent([]).agent)).toBe('escalated');
    expect(asks(g, 'review_gap')).toBe(1);
    return g;
  };

  it('2 を選ぶと、レビューなしで次（共有）に進む', async () => {
    const g = await asked();
    env.answerOption(g, 2, '2. 変更を捨てて調査として報告する');
    const { agent, calls } = scriptedAgent([advance('まとめ')]);
    expect(await env.run(g.gh, agent)).toBe('done');
    expect(calls[0]!.prompt).toContain('今のステージ: ⑥ 結果共有');
    expect(asks(g, 'review_gap')).toBe(1);
  });

  it.each([
    ['選択肢ではない文', 'そのまま進めて'],
    [
      '「種類を元に戻してレビューする」（種類を戻していない）',
      '1. 種類を元に戻してレビューする',
    ],
    [
      'Issue に直接書いた「変更を捨てて調査として報告する」（アプリの記録が無い。分身も本人の名前で書ける）',
      '2. 変更を捨てて調査として報告する',
    ],
  ])('%s の返信では、飛ばさずに、もう一度聞く', async (_, text) => {
    const g = await asked();
    g.reply(text);
    const { agent, calls } = scriptedAgent([advance('まとめ')]);
    expect(await env.run(g.gh, agent)).toBe('escalated');
    expect(calls).toHaveLength(0);
    expect(asks(g, 'review_gap')).toBe(2);
    expect(labelsOf(g)).toContain('twin:implementation');
  });
});

describe('disagreement: 指摘の回数は、選択肢を選んだ返信のあとからだけ数え直す', () => {
  const decision = {
    chosen: 'A 案',
    rationale: '早い',
    alternatives: [{ option: 'B 案', why_not: '遅い' }],
    confidence: 'high' as const,
    reversible: true,
  };
  const revise = { verdict: 'revise' as const, findings_markdown: '違う' };
  const asked = async () => {
    env.setAutonomy('supervised');
    const g = env.gitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/feature' },
      { name: 'twin:selection' },
    ];
    const first = scriptedAgent([
      advance('1', { decision }),
      revise,
      advance('案 1'),
      advance('2', { decision }),
      revise,
      advance('案 2'),
      advance('3', { decision }),
      revise,
      advance('案 3'),
      advance('4', { decision }),
    ]);
    expect(await env.run(g.gh, first.agent)).toBe('escalated');
    expect(asks(g, 'disagreement')).toBe(1);
    return g;
  };

  it('選択肢を選ばない返信では数え直さず、レビュアーを回さずにもう一度聞く', async () => {
    const g = await asked();
    g.reply('実装役の案で進めて');
    const { agent, calls } = scriptedAgent([
      advance('5', { decision }),
      approve,
    ]);
    expect(await env.run(g.gh, agent)).toBe('escalated');
    // 分身は返信を読んで 1 回動くが、レビュアーは回さず、上限の確認がまた出る
    expect(calls.filter((c) => !c.noTools)).toHaveLength(1);
    expect(asks(g, 'disagreement')).toBe(2);
  });

  it('Issue に直接書いた「1. 実装役の案で進める」では数え直さない（分身が毎回書いて、上限を外せないように）', async () => {
    const g = await asked();
    g.reply('1. 実装役の案で進める');
    const { agent, calls } = scriptedAgent([
      advance('5', { decision }),
      approve,
    ]);
    expect(await env.run(g.gh, agent)).toBe('escalated');
    expect(calls.filter((c) => !c.noTools)).toHaveLength(1);
    expect(asks(g, 'disagreement')).toBe(2);
  });

  it('「実装役の案で進める」を選ぶと、数え直してレビューを続ける', async () => {
    const g = await asked();
    env.answerOption(g, 1, '1. 実装役の案で進める');
    const { agent, calls } = scriptedAgent([
      advance('5', { decision }),
      approve,
      advance('実装'),
    ]);
    await env.run(g.gh, agent);
    expect(calls.length).toBeGreaterThan(1);
    expect(asks(g, 'disagreement')).toBe(1);
  });

  it('方針を指示する（返信に書く）を選んで書いた方針は、数え直したうえで分身に渡り、レビュアーが動く', async () => {
    const g = await asked();
    env.answerOption(
      g,
      3,
      '3. 方針を指示する（返信に書く）\n別の案を先に調べて',
    );
    const { agent, calls } = scriptedAgent([
      advance('5', { decision }),
      approve,
      advance('実装'),
    ]);
    await env.run(g.gh, agent);
    expect(calls[0]!.prompt).toContain('別の案を先に調べて');
    // 数え直したので、上限の確認を出さずにレビュアーが動く
    expect(calls[1]!.guard.readOnly).toBe(true);
    expect(asks(g, 'disagreement')).toBe(1);
  });
});
