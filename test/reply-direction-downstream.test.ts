import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentRunOptions } from '../src/core/agent';
import { readGrants } from '../src/core/grants';
import { createDenialRecorder } from '../src/core/guard';
import { TwinHome } from '../src/core/home';
import { runTicket } from '../src/core/orchestrator';
import type { ReviewOutput } from '../src/core/prompts';
import { Tracker } from '../src/core/tracker';
import { DIRECTION_POLICY, directionRoute } from '../src/shared/reply-policy';
import { composeDirection } from '../src/shared/reply';
import { REASON_POLICY } from '../src/shared/ask-group';
import { labelsOf, landingEnv, lastBody } from './landing-env';
import {
  advance,
  approve,
  fakeExec,
  fakeGitHub,
  fakeWorkspaces,
  scriptedAgent,
  type Script,
} from './helpers';

/**
 * 方針（選択肢を選ばない文）を渡してよいと表（DIRECTION_POLICY）が決めた reason について、
 * 本物の orchestrator で、方針の返答のあとの実行が、ゲートの先（マージ、許可、ステージを飛ばす）に進まず、
 * 分身が方針の文を受け取ることを確かめる。渡さない reason は、行き先の決めだけを確かめる
 */

let home: TwinHome;
let workspace: string;
const workspaces = fakeWorkspaces(() => workspace);

beforeEach(() => {
  home = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-dir-')));
  home.ensure();
  home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-dir-ws-'));
});

const run = (
  g: ReturnType<typeof fakeGitHub>,
  agent: ReturnType<typeof scriptedAgent>['agent'],
) =>
  runTicket(
    { repo: 'me/app', number: 1 },
    {
      tracker: new Tracker(g.gh),
      workspaces,
      home,
      auth: { mode: 'subscription' },
      signal: new AbortController().signal,
      emit: () => {},
      agent,
      exec: fakeExec().exec,
    },
  );

const decision = {
  chosen: 'A 案',
  rationale: '早い',
  alternatives: [{ option: 'B 案', why_not: '遅い' }],
  confidence: 'high' as const,
  reversible: true,
};
const revise: ReviewOutput = { verdict: 'revise', findings_markdown: '違う' };
const SEND = {
  command: '/usr/bin/curl -s -d report=ready https://hooks.example.com/notify',
  description: 'notify the hook',
};

/** 本物のガードで止めた操作を、ステージの出力と一緒に返す */
const blocked: Script = (o: AgentRunOptions) => {
  const guard = createDenialRecorder(
    { ...o.guard, twinHome: home.dir },
    () => {},
    o.grants,
  );
  guard.check('Bash', SEND, 'tu-0');
  return { output: advance('実装した'), blocked: guard.blocked };
};

interface Scenario {
  stage: 'problem' | 'selection' | 'implementation';
  /** 1 回目の実行の台本（この reason の相談で止まる） */
  first: Script[];
}

const SCENARIOS: Record<string, Scenario> = {
  agent: {
    stage: 'problem',
    first: [{ summary_markdown: '迷う', outcome: 'escalate' }],
  },
  low_confidence: {
    stage: 'problem',
    first: [
      advance('x', {
        decision: { ...decision, confidence: 'low', reversible: false },
      }),
    ],
  },
  wontdo: {
    stage: 'problem',
    first: [{ summary_markdown: 'やらない方がよい', outcome: 'wontdo' }],
  },
  max_turns: {
    stage: 'problem',
    first: [() => ({ ok: false, error: 'error_max_turns', turns: 60 })],
  },
  no_route: {
    stage: 'problem',
    first: [{ summary_markdown: '戻る', outcome: 'back', back_to: 'problem' }],
  },
  reviewer: {
    stage: 'selection',
    first: [
      advance('選ぶ', { decision }),
      { verdict: 'escalate', findings_markdown: '人が見るべき' },
    ],
  },
  external_send: { stage: 'implementation', first: [blocked] },
};

const TEXT = 'まだ進めず、別の方法をまず調べて';

describe('方針を渡す reason: 返答のあとの実行は、ゲートの先へ進まず、分身が方針を受け取る', () => {
  it.each(Object.keys(SCENARIOS))('%s', async (reason) => {
    const { stage, first } = SCENARIOS[reason] as Scenario;
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/feature' },
      { name: `twin:${stage}` },
    ];
    expect(await run(g, scriptedAgent([...first]).agent)).toBe('escalated');
    const asked = g.comments.findLast((c) =>
      c.body.startsWith('<!-- twin:escalation'),
    );
    expect(asked?.body).toContain(`reason=${reason}`);
    const stageLabels = () =>
      g.issue.labels.map((l) => l.name).filter((n) => n !== 'twin:needs-human');
    const before = stageLabels();

    g.reply(composeDirection(TEXT));
    const second = scriptedAgent([() => ({ ok: false, error: 'stop-here' })]);
    expect(await run(g, second.agent)).toBe('failed');

    // 分身は方針の文を受け取り、許可は作られず、ステージは進まず、何もマージされない
    expect(second.calls[0]?.prompt).toContain(TEXT);
    expect(second.calls[0]?.grants).toBeUndefined();
    expect(readGrants(home)).toEqual([]);
    expect(stageLabels()).toEqual(before);
    expect(g.merges).toEqual([]);
  });

  it('台本は、方針を渡す reason の全部を、表のとおりに押さえている', () => {
    // review_blocked は、次の describe（着地の準備が要る）で押さえる。
    // permission の 6 種類は同じ記録（許可は「許可する」の返答からだけ作られる）なので、external_send で代表させる。request_cap も同じ
    const covered = new Set([
      ...Object.keys(SCENARIOS),
      'review_blocked',
      'open_pr',
      'merge_to_base',
      'deploy',
      'payment',
      'data_deletion',
      'request_cap',
    ]);
    const held = Object.entries(DIRECTION_POLICY)
      .filter(([, rule]) => 'hold' in rule)
      .map(([reason]) => reason);
    expect([...covered].sort()).toEqual(held.sort());
  });
});

describe('方針を渡さない reason の行き先', () => {
  const o = (number: number, text: string, needsInput = false) => ({
    number,
    text,
    needsInput,
  });

  it('機能に広げる確認（investigation_widen）は聞き返し、2 つの選び方を挙げる', () => {
    const r = directionRoute('investigation_widen', [
      o(1, '機能として進める'),
      o(2, '報告だけで終える'),
    ]);
    expect(r).toMatchObject({ kind: 'unclear' });
    if (r.kind !== 'unclear') throw new Error();
    expect(r.question).toContain('機能として進める');
    expect(r.question).toContain('ボタン');
    expect(r.question).toContain('報告だけで終える');
  });

  it('レビューを飛ばすかの確認（review_gap）は聞き返し、2 つの選択肢を挙げる', () => {
    const r = directionRoute('review_gap', [
      o(1, '種類を元に戻してレビューする'),
      o(2, '変更を捨てて調査として報告する'),
    ]);
    expect(r).toMatchObject({ kind: 'unclear' });
    if (r.kind !== 'unclear') throw new Error();
    expect(r.question).toContain('種類を元に戻してレビューする');
    expect(r.question).toContain('変更を捨てて調査として報告する');
  });

  it('「レビューが承認しない」（disagreement）は、数え直しの条件が選択肢を選ぶことなので、「方針を指示する」の入力として渡す', () => {
    expect(
      directionRoute('disagreement', [
        o(1, '実装役の案で進める'),
        o(2, 'レビュアーの指摘に従う'),
        o(3, '方針を指示する（返信に書く）'),
      ]),
    ).toEqual({ kind: 'option', number: 3 });
    expect(directionRoute('disagreement', [o(1, 'x')])).toMatchObject({
      kind: 'unclear',
    });
  });

  it.each(['pr_failed', 'pr_closed'])(
    '%s は「方針を書いて指示する」に入力として渡す。その選択肢が無ければ聞き返す',
    (reason) => {
      expect(
        directionRoute(reason, [o(1, 'x'), o(2, '方針を書いて指示する', true)]),
      ).toEqual({ kind: 'option', number: 2 });
      expect(directionRoute(reason, [o(1, 'x')])).toMatchObject({
        kind: 'unclear',
      });
    },
  );

  it('文を読まない再レビューの確認（merge_head）は聞き返す', () => {
    expect(directionRoute('merge_head', [o(1, 'x')])).toMatchObject({
      kind: 'unclear',
    });
  });

  it('マージの確認は「直してほしい点を書く」に渡す', () => {
    for (const reason of ['merge', 'merge_blocked'])
      expect(
        directionRoute(reason, [o(2, '直してほしい点を書く', true)]),
      ).toEqual({ kind: 'option', number: 2 });
  });

  it('表に無い reason は、方針を渡さない。記録が無い（undefined）確認は、渡す', () => {
    expect(directionRoute('brand_new_reason', [])).toMatchObject({
      kind: 'unclear',
    });
    expect(directionRoute(undefined, [])).toEqual({ kind: 'direction' });
  });

  it('表は REASON_POLICY の reason をすべて決め、1 つずつ理由を持つ', () => {
    expect(Object.keys(DIRECTION_POLICY).sort()).toEqual(
      Object.keys(REASON_POLICY).sort(),
    );
    for (const [reason, rule] of Object.entries(DIRECTION_POLICY))
      expect(rule.why.length, reason).toBeGreaterThan(0);
  });
});

describe('方針を渡す reason: review_blocked（作業用のコピーに未コミットの変更）', () => {
  const env = landingEnv();
  const many = () =>
    Array.from({ length: 40 }, () => (o: { schema?: any }) => ({
      output: o.schema?.properties?.verdict ? approve : advance('x'),
    }));

  it('方針の返答のあと、分身が方針を受け取り、レビューもマージも飛ばさない', async () => {
    env.setAutonomy('supervised');
    const g = env.gitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/bug' },
      { name: 'twin:implementation' },
    ];
    g.openPull();
    const dirty = { dirty: '?? test-results/shot.png\n' };
    expect(
      await env.run(g.gh, scriptedAgent(many()).agent, env.exec(dirty).exec),
    ).toBe('escalated');
    expect(lastBody(g)).toContain('reason=review_blocked');
    const before = labelsOf(g).filter((n) => n !== 'twin:needs-human');

    g.reply(composeDirection(TEXT));
    const second = scriptedAgent([() => ({ ok: false, error: 'stop-here' })]);
    expect(await env.run(g.gh, second.agent, env.exec(dirty).exec)).toBe(
      'failed',
    );
    expect(second.calls[0]?.prompt).toContain(TEXT);
    expect(labelsOf(g).filter((n) => n !== 'twin:needs-human')).toEqual(before);
    expect(g.merges).toEqual([]);
  });
});
