import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunResult } from '../src/core/agent';
import { runTicket } from '../src/core/orchestrator';
import { stageComment } from '../src/core/prompts';
import { TwinService } from '../src/core/service';
import { Tracker } from '../src/core/tracker';
import { composeAnswer } from '../src/shared/reply';
import type { RunEvent, RunState } from '../src/shared/types';
import {
  advance,
  approve,
  NO_SPEC_WORKFLOW,
  fakeGitHub,
  fakeWorkspaces,
  scriptedAgent,
} from './helpers';
import { landingEnv } from './landing-env';

/**
 * 本人がアプリでする答え（ボタンの answerTicket、打った文の sendTypedReply）が、記録されて、次の実行で選んだ選択肢として読まれることを、
 * answers.jsonl を手で書かずに確かめる。記録が付かないと、アプリで答えても決まりを緩める効果が働かない
 */

const env = landingEnv();
const workspaces = fakeWorkspaces(() => env.workspace);
const auth = { mode: 'subscription' } as const;
const ID = 'me/app#1';
const states: RunState[] = [];
const events: RunEvent[] = [];

beforeEach(() => {
  states.length = 0;
  events.length = 0;
});

const serviceFor = (
  g: ReturnType<typeof fakeGitHub>,
  run: ReturnType<typeof scriptedAgent>['agent'],
  chat?: () => Promise<AgentRunResult>,
) =>
  new TwinService(
    env.home,
    { onRunEvent: (e) => events.push(e), onRunState: (s) => states.push(s) },
    {
      tracker: new Tracker(g.gh),
      workspaces: workspaces,
      agent: chat as never,
      run: { agent: run, exec: env.exec().exec, sleep: async () => {} },
    },
  );
const finished = () =>
  vi.waitFor(() => {
    const last = states.at(-1);
    expect(last?.active).toEqual([]);
    expect(Object.keys(last?.last ?? {})).toEqual(['me/app#1']);
  });
const asks = (g: ReturnType<typeof fakeGitHub>, reason: string) =>
  g.comments.filter((c) => c.body.includes(`reason=${reason} `));
const lastAsk = (g: ReturnType<typeof fakeGitHub>) =>
  g.comments.findLast((c) => c.body.startsWith('<!-- twin:escalation'))!;

const decision = {
  chosen: 'A 案',
  rationale: '早い',
  alternatives: [{ option: 'B 案', why_not: '遅い' }],
  confidence: 'high' as const,
  reversible: true,
};
const revise = { verdict: 'revise' as const, findings_markdown: '違う' };

describe('disagreement: アプリの答えで、指摘の回数を数え直す', () => {
  const asked = async () => {
    env.setAutonomy('supervised');
    const g = env.gitHub();
    g.setWorkflow(NO_SPEC_WORKFLOW);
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
    expect(asks(g, 'disagreement')).toHaveLength(1);
    return g;
  };

  it('ボタン（answerTicket）で「実装役の案で進める」を選ぶと、レビュアーが動く', async () => {
    const g = await asked();
    const { agent, calls } = scriptedAgent([
      advance('5', { decision }),
      approve,
      advance('実装'),
    ]);
    await serviceFor(g, agent).answerTicket(
      ID,
      '1. 実装役の案で進める',
      auth,
      lastAsk(g).id,
    );
    await finished();
    expect(calls[1]!.guard.readOnly).toBe(true);
    expect(asks(g, 'disagreement')).toHaveLength(1);
  });

  it('打った文（sendTypedReply）で選んでも、同じ', async () => {
    const g = await asked();
    const { agent, calls } = scriptedAgent([
      advance('5', { decision }),
      approve,
      advance('実装'),
    ]);
    const chat = async (): Promise<AgentRunResult> => ({
      ok: true,
      text: `<<<TWIN_REPLY\n${JSON.stringify({ kind: 'answer', option: 1, input: '' })}\nTWIN_REPLY>>>`,
      costUsd: 0,
      turns: 1,
      blocked: [],
    });
    const service = serviceFor(g, agent, chat);
    const r = await service.interpretReply(
      ID,
      lastAsk(g).id,
      'そのままでいい',
      auth,
    );
    if (r.kind !== 'answer') throw new Error(`answer のはず: ${r.kind}`);
    await service.sendTypedReply(ID, r.interpretationId, auth);
    await finished();
    expect(calls[1]!.guard.readOnly).toBe(true);
    expect(asks(g, 'disagreement')).toHaveLength(1);
  });
});

describe('review_gap: アプリの答えで、レビューを飛ばして報告に進む', () => {
  it('ボタンで「変更を捨てて調査として報告する」を選ぶと、結果共有に進む', async () => {
    env.setAutonomy('supervised');
    const g = env.gitHub();
    g.setWorkflow(NO_SPEC_WORKFLOW);
    g.setWorkflow('---\nroutes:\n  bug: [problem, report, done]\n---\n');
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/bug' },
      { name: 'twin:implementation' },
    ];
    g.reply(stageComment('implementation', advance('実装した'), 'r1'));
    expect(await env.run(g.gh, scriptedAgent([]).agent)).toBe('escalated');
    const { agent, calls } = scriptedAgent([advance('まとめ')]);
    await serviceFor(g, agent).answerTicket(
      ID,
      '2. 変更を捨てて調査として報告する',
      auth,
      lastAsk(g).id,
    );
    await finished();
    expect(calls[0]!.prompt).toContain('今の段階: ⑥ 結果共有');
    expect(asks(g, 'review_gap')).toHaveLength(1);
  });
});

describe('investigation_widen: アプリの答えで、調査を機能に広げる', () => {
  it('ボタンで「機能として進める」を選ぶと、広げる', async () => {
    env.setAutonomy('supervised');
    const g = env.gitHub();
    g.setWorkflow(NO_SPEC_WORKFLOW);
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/investigation' },
      { name: 'twin:problem' },
    ];
    const back = advance('変更が要る', {
      outcome: 'back',
      back_to: 'implementation',
    });
    expect(await env.run(g.gh, scriptedAgent([back]).agent)).toBe('escalated');
    const { agent } = scriptedAgent(Array.from({ length: 4 }, () => back));
    await serviceFor(g, agent).answerTicket(
      ID,
      '1. 機能として進める',
      auth,
      lastAsk(g).id,
    );
    await finished();
    expect(g.issue.labels.map((l) => l.name)).toContain('twin:kind/feature');
  });
});

describe('PR の確認: アプリの答えで、PR を作り直す・閉じた PR を通す', () => {
  const full = () => [
    advance('課題'),
    advance('案'),
    advance('選ぶ', { decision }),
    approve,
    advance('実装した'),
    advance('テスト OK'),
    approve,
    advance('まとめ'),
  ];
  const runFirst = async (g: ReturnType<typeof fakeGitHub>) => {
    env.setAutonomy('supervised');
    return runTicket(
      { repo: 'me/app', number: 1 },
      {
        tracker: new Tracker(g.gh),
        workspaces,
        home: env.home,
        auth,
        signal: new AbortController().signal,
        emit: (e) => events.push(e),
        agent: scriptedAgent(full()).agent,
        exec: env.exec().exec,
        sleep: async () => {},
      },
    );
  };

  it('「PR を作れなかった」に、ボタンで「もう一度試す」と答えると、実装をやり直さず PR を作る', async () => {
    const g = env.gitHub();
    g.setWorkflow(NO_SPEC_WORKFLOW);
    g.state.branchAhead = 1;
    g.state.createErrors = Array.from({ length: 2 }, () => 'HTTP 403');
    expect(await runFirst(g)).toBe('escalated');
    expect(asks(g, 'pr_failed')).toHaveLength(1);
    const { agent, calls } = scriptedAgent([
      advance('テスト OK'),
      approve,
      advance('まとめ'),
    ]);
    await serviceFor(g, agent).answerTicket(
      ID,
      '1. もう一度試す',
      auth,
      lastAsk(g).id,
    );
    await finished();
    expect(g.created).toHaveLength(1);
    expect(calls[0]!.prompt).toContain('今の段階: ⑤ レビュー');
  });

  it('「閉じた PR がある」に、書いた方針（answerTicket）で答えると、実装をやり直す', async () => {
    const g = env.gitHub();
    g.setWorkflow(NO_SPEC_WORKFLOW);
    g.state.branchAhead = 1;
    g.openPull({ number: 5, state: 'closed' });
    expect(await runFirst(g)).toBe('escalated');
    expect(asks(g, 'pr_closed')).toHaveLength(1);
    const { agent, calls } = scriptedAgent([advance('直した')]);
    await serviceFor(g, agent).answerTicket(
      ID,
      composeAnswer(
        { number: 2, text: '方針を書いて指示する', needsInput: true },
        'テストを足してから',
      ),
      auth,
      lastAsk(g).id,
    );
    await finished();
    expect(calls[0]!.prompt).toContain('今の段階: ④ 実装');
    expect(calls[0]!.prompt).toContain('テストを足してから');
    // 方針で実装をやり直したあと、また閉じた PR を聞く
    expect(asks(g, 'pr_closed')).toHaveLength(2);
  });
});
