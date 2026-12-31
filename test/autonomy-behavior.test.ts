import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { decide } from '../src/core/guard';
import { autonomyMeaning } from '../src/renderer/autonomy';
import type { Autonomy, RunEvent } from '../src/shared/types';
import {
  advance,
  approve,
  approveNeedsHuman,
  NO_SPEC_WORKFLOW,
  scriptedAgent,
  type Script,
} from './helpers';
import { labelsOf, landingEnv } from './landing-env';

/**
 * 任せ方の文（autonomyMeaning）が言う事実を、実行で確かめる。
 * 文を変えたら、ここの事実と突き合わせて直す。事実が変わったら、文が嘘になる前にここが落ちる
 */

const env = landingEnv();

const decision = {
  chosen: '案 B',
  rationale: '簡単',
  alternatives: [{ option: '案 A', why_not: '手間' }],
  confidence: 'high' as const,
  reversible: true,
};

/** 課題から結果共有まで（機能の手順）。review は実装のレビューの結果 */
const fullRun = (review = approve): Script[] => [
  advance('課題'),
  advance('案'),
  advance('選ぶ', { decision }),
  approve,
  advance('実装した'),
  advance('テスト OK'),
  review,
  advance('まとめ'),
];

async function runFromStart(autonomy: Autonomy, review = approve) {
  env.setAutonomy(autonomy);
  const g = env.gitHub();
  g.setWorkflow(NO_SPEC_WORKFLOW);
  // 実装のあと、GitHub にベースより先の作業ブランチがある
  g.state.branchAhead = 1;
  const events: RunEvent[] = [];
  const { agent } = scriptedAgent(fullRun(review));
  const result = await env.run(g.gh, agent, env.exec().exec, events);
  const asked = g.comments.filter((c) =>
    c.body.startsWith('<!-- twin:escalation'),
  );
  return { g, events, result, asked, text: events.at(-1)?.text ?? '' };
}

const ghPrCreate = { command: 'gh pr create --title t --body b' };
const ctx = (autonomy: Autonomy) => ({
  workspace: os.tmpdir(),
  baseBranch: 'main',
  autonomy,
});

describe('assist の文: ブランチの中だけ。PR は出さず、マージもしない', () => {
  const { summary: sentence, details } = autonomyMeaning('assist');

  it('文が言っていること', () => {
    expect(details).toEqual([]);
    expect(sentence).toContain('ブランチの中に作るだけ');
    expect(sentence).toContain('PR は出さず、マージもしません');
    expect(sentence).toContain('PR を出そうとしたら止めて、あなたに聞きます');
  });

  it('最後まで走らせても、PR は作られず、マージも聞かれず、マージもされない', async () => {
    const r = await runFromStart('assist');
    expect(r.g.created).toHaveLength(0);
    expect(r.g.merges).toHaveLength(0);
    expect(r.asked).toHaveLength(0);
    expect(r.result).toBe('done');
    expect(labelsOf(r.g)).toContain('twin:done');
    expect(r.text).toBe('完了しました（PR が無いので、マージはしていません）');
  });

  it('エージェントが PR を出そうとしたら、ガードが止めて本人に聞く（ほかの任せ方では止めない）', () => {
    expect(decide('Bash', ghPrCreate, ctx('assist'))).toMatchObject({
      behavior: 'deny',
      escalation: 'open_pr',
    });
    expect(decide('Bash', ghPrCreate, ctx('supervised'))).toEqual({
      behavior: 'allow',
    });
    expect(decide('Bash', ghPrCreate, ctx('dark'))).toEqual({
      behavior: 'allow',
    });
  });
});

describe('supervised の文: PR を出すまで聞かずに進み、マージの前に聞く', () => {
  const { summary, details } = autonomyMeaning('supervised');

  it('文が言っていること', () => {
    expect(summary).toContain('PR にして出すところまで、聞かずに進めます');
    expect(summary).toContain('PR ごとにマージするかをあなたに聞きます');
    const sentence = details.join('');
    // 例外の条件を、言い漏らさない
    for (const condition of [
      'アプリで「マージする」と答えたあと',
      '分身が自分でコンフリクトを直した',
      'それ以上何も書かず',
      '人の確認は不要と承認し',
      '変更の大きさが基準内',
      'チェックと確認が通り',
      '72 時間以内',
      '3 回まで',
      '1 つでも外れたら聞きます',
    ])
      expect(sentence).toContain(condition);
    // 回数は test/landing-flow.test.ts の「PR がベースブランチとコンフリクトしているとき」が確かめている
    expect(sentence).toContain(
      'ベースブランチの状態ごとに 1 回、1 つの PR で最大 3 回まで',
    );
  });

  it('PR は聞かずに作られ、マージの前に 1 回だけ聞かれ、マージはされない', async () => {
    const r = await runFromStart('supervised');
    expect(r.g.created).toHaveLength(1);
    expect(r.asked).toHaveLength(1);
    expect(r.g.merges).toHaveLength(0);
    expect(r.result).toBe('escalated');
    expect(r.text).toBe('本人に確認: PR #101 をマージしてよいか');
  });
});

describe('dark の文: マージまで聞かずに進む。人が見るべきときだけ聞く', () => {
  const { summary, details } = autonomyMeaning('dark');

  it('文が言っていること', () => {
    expect(summary).toContain('マージまで、聞かずに進めます');
    expect(summary).toContain('AI レビュアーが人の確認を求めたとき');
    expect(summary).toContain('マージせずに聞きます');
    const sentence = details.join('');
    expect(sentence).toContain(
      'WORKFLOW.md の merge の基準（行数、ファイル数、守るパス）',
    );
    expect(sentence).toContain('確かめる手段が無いとき');
    expect(sentence).toContain('チェックの失敗があるとき');
    expect(sentence).toContain(
      'ベースブランチの状態ごとに 1 回、1 つの PR で最大 3 回まで',
    );
  });

  it('人の確認が要らないと判断されたら、聞かずにマージする', async () => {
    const r = await runFromStart('dark');
    expect(r.g.created).toHaveLength(1);
    expect(r.asked).toHaveLength(0);
    expect(r.g.merges).toHaveLength(1);
    expect(r.result).toBe('done');
  });

  it('AI レビュアーが人の確認を求めたら、マージせずに聞く', async () => {
    const r = await runFromStart('dark', approveNeedsHuman);
    expect(r.g.merges).toHaveLength(0);
    expect(r.asked).toHaveLength(1);
    expect(r.result).toBe('escalated');
  });
});
