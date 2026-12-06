import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { TwinHome } from '../src/core/home';
import { runTicket } from '../src/core/orchestrator';
import {
  reviewComment,
  stageComment,
  type ReviewOutput,
} from '../src/core/prompts';
import { Tracker, type GhApi } from '../src/core/tracker';
import type { Workspaces } from '../src/core/workspace';
import type { Autonomy, RunEvent } from '../src/shared/types';
import {
  HEAD_SHA,
  advance,
  approve,
  approveNeedsHuman,
  fakeExec,
  fakeGitHub,
  scriptedAgent,
} from './helpers';

let home: TwinHome;
let workspace: string;
const workspaces = {
  ensure: async () => workspace,
  rootClone: async () => '/root/app',
} as unknown as Workspaces;

beforeEach(() => {
  home = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-land-')));
  home.ensure();
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-land-ws-'));
});

const setAutonomy = (autonomy: Autonomy) =>
  home.saveConfig({ ...home.loadConfig(), repos: ['me/app'], autonomy });

const run = (
  gh: GhApi,
  agent = scriptedAgent([]).agent,
  exec = fakeExec().exec,
  events: RunEvent[] = [],
) =>
  runTicket(
    { repo: 'me/app', number: 1 },
    {
      tracker: new Tracker(gh),
      workspaces,
      home,
      auth: { mode: 'subscription' },
      signal: new AbortController().signal,
      emit: (e) => events.push(e),
      agent,
      exec,
    },
  );

const labels = (g: ReturnType<typeof fakeGitHub>) =>
  g.issue.labels.map((l) => l.name);

/** 実装のレビューが承認され、結果共有まで済んだところ（あとは着地だけ）の Issue */
function atLanding(
  review: ReviewOutput = approve,
  head: string | null = HEAD_SHA,
) {
  const g = fakeGitHub();
  g.issue.labels = [
    { name: 'twin' },
    { name: 'twin:kind/bug' },
    { name: 'twin:report' },
  ];
  g.reply(stageComment('implementation', advance('実装した'), 'r1'));
  g.reply(reviewComment('review', review, 1, head ?? undefined));
  g.reply(stageComment('report', advance('まとめ'), 'r2'));
  return g;
}

const lastBody = (g: ReturnType<typeof fakeGitHub>) => g.comments.at(-1)!.body;

describe('任せ方が dark で、人が見なくてよいとき', () => {
  it('承認したコミットにだけマージし、理由を Issue に書いて完了にする。作業用のコピーも片付ける', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    const ex = fakeExec({ numstat: '10\t2\tsrc/a.ts\n' });
    const events: RunEvent[] = [];
    const { agent, calls } = scriptedAgent([]);
    expect(await run(g.gh, agent, ex.exec, events)).toBe('done');
    expect(calls).toHaveLength(0);
    expect(g.merges).toEqual([
      {
        number: 7,
        body: { merge_method: 'squash', sha: HEAD_SHA },
      },
    ]);
    expect(ex.calls).toContain('gh pr ready 7 --repo me/app');
    expect(ex.calls).toContain('hop rm twin/app-1');
    expect(ex.calls.indexOf('gh pr ready 7 --repo me/app')).toBeLessThan(
      ex.calls.length,
    );
    expect(lastBody(g)).toContain(`<!-- twin:merged pr=7 sha=${HEAD_SHA} -->`);
    expect(lastBody(g)).toContain('人の確認は要らないと判断しました');
    expect(lastBody(g)).toContain('テストで確かめられた小さな変更');
    expect(labels(g)).toContain('twin:done');
    expect(events.at(-1)?.text).toBe('完了しました（PR #7 をマージしました）');
  });

  it('確認コマンド（merge.verify）が成功し、GitHub のチェックが無くてもマージする', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    g.checkRuns.length = 0;
    const ex = fakeExec({ workflow: '---\nmerge:\n  verify: "true"\n---\n' });
    expect(await run(g.gh, undefined, ex.exec)).toBe('done');
    expect(g.merges).toHaveLength(1);
  });
});

describe('マージしないで本人に聞くとき', () => {
  it('承認のあとにコミットが増えていたら、マージせず、再レビューか確認かを聞く', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull({ head: { sha: '2222222222222222222222222222222222222222' } });
    expect(await run(g.gh)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(labels(g)).toContain('twin:needs-human');
    expect(labels(g)).not.toContain('twin:done');
    const body = lastBody(g);
    expect(body).toContain('reason=merge_head');
    expect(body).toContain('承認のあとにコミットが増えています');
    expect(body).toContain('1. もう一度レビューさせる（推奨）');
    expect(body).toContain('2. そのまま確認する');
  });

  it('レビューにコミットの記録が無いときも、承認済みとは見なさない', async () => {
    setAutonomy('dark');
    const g = atLanding(approve, null);
    g.openPull();
    expect(await run(g.gh)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(lastBody(g)).toContain('reason=merge_head');
  });

  it('変更が大きいとき（行数）は、dark でもマージせず聞く。理由を見てほしいものに書く', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    const ex = fakeExec({ numstat: '300\t10\tsrc/a.ts\n' });
    expect(await run(g.gh, undefined, ex.exec)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    const body = lastBody(g);
    expect(body).toContain('reason=merge ');
    expect(body).toContain('310 行');
    expect(body).toContain('https://github.com/me/app/pull/7/files');
    expect(body).not.toContain('（推奨）');
  });

  it('人が見る決まりのパス（package.json）を変えたら、小さくても聞く', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    const ex = fakeExec({ numstat: '1\t1\tpackage.json\n' });
    expect(await run(g.gh, undefined, ex.exec)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(lastBody(g)).toContain('package.json');
  });

  it('レビュアーが人の確認が要ると言ったら、見てほしい場所つきで聞く', async () => {
    setAutonomy('dark');
    const g = atLanding(approveNeedsHuman);
    g.openPull();
    expect(await run(g.gh)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    const body = lastBody(g);
    expect(body).toContain('**PR #7 をマージしてよいか**');
    expect(body).toContain('権限のチェックが変わる');
    expect(body).toContain(
      '[src/auth.ts（10-24）: 権限の判定](https://github.com/me/app/pull/7/files)',
    );
    expect(body).toContain('1. マージする\n');
    expect(body).toContain('2. 直してほしい点を書く');
    expect(body).toContain('3. マージしないで終える');
    expect(body).toContain('推奨の理由');
  });

  it('確かめる手段が無い（確認コマンドも GitHub のチェックも無い）ときは聞く', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    g.checkRuns.length = 0;
    expect(await run(g.gh)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(lastBody(g)).toContain('確かめる手段が設定されていません');
  });

  it('確認コマンドが失敗したら、マージせず、出力の終わりを添えて聞く', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    const events: RunEvent[] = [];
    const ex = fakeExec({
      workflow:
        '---\nmerge:\n  verify: "echo テスト 3 件が失敗 >&2; exit 1"\n---\n',
    });
    expect(await run(g.gh, undefined, ex.exec, events)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(lastBody(g)).toContain('reason=merge_blocked');
    expect(lastBody(g)).toContain('テスト 3 件が失敗');
    expect(events.map((e) => e.text).join('\n')).toContain('テスト 3 件が失敗');
  });

  it('コンフリクトしているときは聞く', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull({ mergeable: false });
    expect(await run(g.gh)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(lastBody(g)).toContain('reason=merge_blocked');
  });

  it('GitHub のチェックが失敗しているときは聞く', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    g.checkRuns.push({ status: 'completed', conclusion: 'failure' });
    expect(await run(g.gh)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
  });
});

describe('supervised: マージの前に聞く', () => {
  it('PR を ready にして聞き、見てほしいところが無いときは勧める。「マージする」と答えたらマージして完了にする', async () => {
    setAutonomy('supervised');
    const g = atLanding();
    g.openPull();
    const ex = fakeExec({ numstat: '5\t0\tREADME.md\n' });
    expect(await run(g.gh, undefined, ex.exec)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(ex.calls).toContain('gh pr ready 7 --repo me/app');
    const asked = lastBody(g);
    expect(asked).toContain('1. マージする（推奨）');
    expect(asked).toContain(`head=${HEAD_SHA}`);

    g.reply('1. マージする');
    expect(await run(g.gh, undefined, ex.exec)).toBe('done');
    expect(g.merges).toHaveLength(1);
    expect(lastBody(g)).toContain('あなたの返答（マージする）に従いました');
    expect(labels(g)).toContain('twin:done');
    expect(labels(g)).not.toContain('twin:needs-human');
  });

  it('答えたあとで PR の先頭が進んでいたら、マージせずもう一度聞く', async () => {
    setAutonomy('supervised');
    const g = atLanding();
    const pull = g.openPull();
    expect(await run(g.gh)).toBe('escalated');
    pull.head.sha = '3333333333333333333333333333333333333333';
    g.reply('1');
    expect(await run(g.gh)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(lastBody(g)).toContain('reason=merge_head');
  });

  it('直してほしい点を書いて返すと、その文を持って実装に戻る', async () => {
    setAutonomy('supervised');
    const g = atLanding();
    g.openPull();
    expect(await run(g.gh)).toBe('escalated');
    g.reply('2. 直してほしい点を書く\n\n```\n名前を user_id に揃えて\n```');
    const { agent, calls } = scriptedAgent([
      () => ({ ok: false, error: 'stop' }),
    ]);
    await run(g.gh, agent);
    expect(g.merges).toHaveLength(0);
    expect(labels(g)).toContain('twin:implementation');
    expect(calls[0]?.prompt).toContain('名前を user_id に揃えて');
  });

  it('選択肢に当てはまらない文は、直してほしい点として扱い、そう記録する', async () => {
    setAutonomy('supervised');
    const g = atLanding();
    g.openPull();
    await run(g.gh);
    g.reply('ここの関数名がわかりにくい');
    const events: RunEvent[] = [];
    const { agent, calls } = scriptedAgent([
      () => ({ ok: false, error: 'stop' }),
    ]);
    await run(g.gh, agent, undefined, events);
    expect(labels(g)).toContain('twin:implementation');
    expect(calls[0]?.prompt).toContain('ここの関数名がわかりにくい');
    expect(events.map((e) => e.text).join('\n')).toContain(
      '選択肢に当てはまらない',
    );
  });

  it('「マージしないで終える」と答えたら、マージせず完了にする', async () => {
    setAutonomy('supervised');
    const g = atLanding();
    g.openPull();
    await run(g.gh);
    g.reply('3. マージしないで終える');
    const events: RunEvent[] = [];
    expect(await run(g.gh, undefined, undefined, events)).toBe('done');
    expect(g.merges).toHaveLength(0);
    expect(labels(g)).toContain('twin:done');
    expect(events.at(-1)?.text).toBe(
      '完了しました（PR はマージせず、開いたままです）',
    );
  });

  it('承認後のコミットの確認に「もう一度レビューさせる」と答えたら、レビューに戻る', async () => {
    setAutonomy('supervised');
    const g = atLanding();
    g.openPull({ head: { sha: '2222222222222222222222222222222222222222' } });
    await run(g.gh);
    g.reply('1. もう一度レビューさせる');
    const { agent, calls } = scriptedAgent([
      () => ({ ok: false, error: 'stop' }),
    ]);
    await run(g.gh, agent);
    expect(labels(g)).toContain('twin:review');
    expect(calls[0]?.prompt).toContain('今のコミットをレビューし直して');
  });
});

describe('着地の前の、承認の固定', () => {
  it('レビュアーを動かす前に HEAD を記録し、人が見るべきかと一緒に印に書く。結果共有はコードを変えない', async () => {
    setAutonomy('dark');
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/docs' },
      { name: 'twin:implementation' },
    ];
    g.openPull();
    const ex = fakeExec();
    const { agent, calls } = scriptedAgent([
      advance('文言を直した'),
      advance('確かめた'),
      approve,
      advance('まとめ'),
    ]);
    expect(await run(g.gh, agent, ex.exec)).toBe('done');
    const review = g.comments.find((c) => c.body.includes('twin:review'))!.body;
    expect(review.split('\n')[0]).toBe(
      `<!-- twin:review gate=review verdict=approve round=1 head=${HEAD_SHA} human_review=not_needed -->`,
    );
    expect(
      ex.calls.filter((c) => c === 'git rev-parse HEAD').length,
    ).toBeGreaterThan(0);
    expect(calls[3]?.guard.noDelivery).toBe(true);
    expect(calls[0]?.guard.noDelivery).toBeFalsy();
    expect(g.merges).toHaveLength(1);
  });

  it('⑤ の承認に、人が見るべきかの判定が無ければ、失敗にする', async () => {
    setAutonomy('dark');
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/docs' },
      { name: 'twin:implementation' },
    ];
    const { agent } = scriptedAgent([
      advance('直した'),
      advance('確かめた'),
      { verdict: 'approve', findings_markdown: 'ok' },
    ]);
    const events: RunEvent[] = [];
    expect(await run(g.gh, agent, undefined, events)).toBe('failed');
    expect(events.map((e) => e.text).join('\n')).toContain(
      'レビュアーが失敗しました: 出力の形が違います',
    );
  });

  it('needed なのに look_at が空なら、失敗にする', async () => {
    setAutonomy('dark');
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/docs' },
      { name: 'twin:implementation' },
    ];
    const { agent } = scriptedAgent([
      advance('直した'),
      advance('確かめた'),
      { ...approveNeedsHuman, look_at: [] },
    ]);
    const events: RunEvent[] = [];
    expect(await run(g.gh, agent, undefined, events)).toBe('failed');
    expect(events.map((e) => e.text).join('\n')).toContain(
      'レビュアーが失敗しました: 出力の形が違います',
    );
  });
});

describe('着地しない手順', () => {
  it('調査は PR を調べない。完了のログも「マージ」と言わない', async () => {
    setAutonomy('dark');
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/investigation' },
      { name: 'twin:report' },
    ];
    const asked: string[] = [];
    const gh: GhApi = async (m, p, b) => {
      asked.push(`${m} ${p}`);
      return g.gh(m, p, b);
    };
    const events: RunEvent[] = [];
    const { agent } = scriptedAgent([advance('分かったこと')]);
    expect(await run(gh, agent, undefined, events)).toBe('done');
    expect(asked.some((a) => a.includes('/pulls'))).toBe(false);
    expect(events.at(-1)?.text).toBe('完了しました');
  });

  it('PR が無い記載の修正は、マージせず完了にする。何が起きたかを書く', async () => {
    setAutonomy('dark');
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/docs' },
      { name: 'twin:report' },
    ];
    g.reply(stageComment('implementation', advance('直した'), 'r1'));
    g.reply(reviewComment('review', approve, 1, HEAD_SHA));
    g.reply(stageComment('report', advance('まとめ'), 'r2'));
    const events: RunEvent[] = [];
    expect(await run(g.gh, undefined, undefined, events)).toBe('done');
    expect(g.merges).toHaveLength(0);
    expect(events.at(-1)?.text).toBe(
      '完了しました（PR が無いので、マージはしていません）',
    );
  });
});
