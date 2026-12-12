import { describe, expect, it } from 'vitest';
import { stageComment } from '../src/core/prompts';
import { routeConsequences } from '../src/shared/route-change';
import type { Stage } from '../src/shared/types';
import { advance, scriptedAgent } from './helpers';
import { labelsOf, landingEnv, lastBody } from './landing-env';

/**
 * 手順の変更のカードが言う「起きること」を、実際のオーケストレーター（runTicket）の動きに結びつける。
 * 文を書き換えたら、ここで動きを確かめ直す。
 */

const env = landingEnv();
const { run, setAutonomy, atLanding } = env;

const AFTER_NO_REVIEW: Stage[] = ['problem', 'report', 'done'];
const BEFORE: Stage[] = [
  'problem',
  'implementation',
  'review',
  'report',
  'done',
];
const route = (kind: string, stages: Stage[]) =>
  `---\nroutes:\n  ${kind}: [${stages.join(', ')}]\n---\n`;
const impl = stageComment('implementation', advance('実装した'), 'r1');

/** review を外した手順（bug: problem → report）で、チケットが stage にいるとき */
function ticketAt(stage: Stage, after: Stage[], withImplementation = false) {
  setAutonomy('supervised'); // repos を設定に入れる
  const g = env.gitHub();
  g.setWorkflow(route('bug', after));
  g.issue.labels = [
    { name: 'twin' },
    { name: 'twin:kind/bug' },
    { name: `twin:${stage}` },
  ];
  if (withImplementation) g.reply(impl);
  return g;
}

describe('review を外したときの、進行中のチケット（カードの文の根拠: orchestrator の「手順に無いステージ」の分岐）', () => {
  const text = routeConsequences(BEFORE, AFTER_NO_REVIEW, 'supervised').join(
    '\n',
  );

  it('実装にいるチケットは、続ける前に確認が出る（review_gap）', async () => {
    expect(text).toContain('実装またはレビューの段階にいるチケットは');
    const g = ticketAt('implementation', AFTER_NO_REVIEW);
    const { agent, calls } = scriptedAgent([advance('x')]);
    expect(await run(g.gh, agent)).toBe('escalated');
    expect(calls).toHaveLength(0);
    expect(lastBody(g)).toContain('reason=review_gap');
    expect(labelsOf(g)).toContain('twin:needs-human');
  });

  it('レビューにいるチケットも、確認が出る（review_gap）', async () => {
    const g = ticketAt('review', AFTER_NO_REVIEW, true);
    const { agent, calls } = scriptedAgent([advance('x')]);
    expect(await run(g.gh, agent)).toBe('escalated');
    expect(calls).toHaveLength(0);
    expect(lastBody(g)).toContain('reason=review_gap');
  });

  it('結果共有にいるチケットは、確認なしで結果共有を終えて完了し、PR はマージされず開いたまま', async () => {
    expect(text).toContain(
      '結果共有の段階にいるチケットは、確認なしでそのまま結果共有を終えて完了します（PR はマージされず、開いたままです）',
    );
    const g = ticketAt('report', AFTER_NO_REVIEW, true);
    g.openPull();
    const { agent, calls } = scriptedAgent([advance('まとめ')]);
    expect(await run(g.gh, agent)).toBe('done');
    expect(calls).toHaveLength(1);
    expect(g.comments.some((c) => c.body.includes('reason=review_gap'))).toBe(
      false,
    );
    expect(g.merges).toEqual([]);
    expect(g.pulls[0]).toMatchObject({ state: 'open', merged: false });
  });

  describe('結果共有も外れる手順（problem だけ）', () => {
    const after: Stage[] = ['problem', 'done'];
    const t = routeConsequences(BEFORE, after, 'supervised').join('\n');

    it('結果共有にいて実装済みの記録があるチケットは、確認が出る', async () => {
      expect(t).toContain('実装済みの記録があれば確認が出て');
      const g = ticketAt('report', after, true);
      expect(await run(g.gh)).toBe('escalated');
      expect(lastBody(g)).toContain('reason=review_gap');
    });

    it('結果共有にいて実装済みの記録が無いチケットは、確認なしで完了へ進む', async () => {
      expect(t).toContain('無ければ完了へ進みます');
      const g = ticketAt('report', after, false);
      const { agent, calls } = scriptedAgent([]);
      expect(await run(g.gh, agent)).toBe('done');
      expect(calls).toHaveLength(0);
    });
  });
});

describe('PR のマージの判断が新しく動くときの文（カードの文の根拠: landing の confirmed || (autonomy === dark && !humanNeeded)）', () => {
  const before: Stage[] = ['problem', 'report', 'done'];
  const after = BEFORE;

  it('supervised: レビュアーが人の確認は不要と言い、小さな変更でも、必ずマージの前に聞く。マージしない', async () => {
    expect(routeConsequences(before, after, 'supervised').join('\n')).toContain(
      '必ずマージの前にあなたへ確認が出ます',
    );
    setAutonomy('supervised');
    const g = atLanding();
    g.openPull();
    expect(await run(g.gh)).toBe('escalated');
    expect(g.merges).toEqual([]);
    expect(lastBody(g)).toContain('reason=merge ');
  });

  it('assist も同じ: 自分ではマージしない', async () => {
    expect(routeConsequences(before, after, 'assist').join('\n')).toContain(
      '必ずマージの前にあなたへ確認が出ます',
    );
    setAutonomy('assist');
    const g = atLanding();
    g.openPull();
    expect(await run(g.gh)).toBe('escalated');
    expect(g.merges).toEqual([]);
  });

  it('dark: 人の確認は不要で、基準内で、確かめる手段があるなら、自分でマージする', async () => {
    expect(routeConsequences(before, after, 'dark').join('\n')).toContain(
      '分身が自分で PR をマージします',
    );
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    expect(await run(g.gh)).toBe('done');
    expect(g.merges).toHaveLength(1);
  });

  it('dark: 変更が基準を超えるなら、自分ではマージせず、マージの前に確認が出る', async () => {
    expect(routeConsequences(before, after, 'dark').join('\n')).toContain(
      'そうでなければ、マージの前にあなたへ確認が出ます',
    );
    setAutonomy('dark');
    const g = atLanding();
    g.openPull({ additions: 300, deletions: 10 });
    expect(await run(g.gh)).toBe('escalated');
    expect(g.merges).toEqual([]);
  });
});
