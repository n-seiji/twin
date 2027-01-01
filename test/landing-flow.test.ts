import { describe, expect, it } from 'vitest';
import { reviewComment, stageComment } from '../src/core/prompts';
import type { GhApi } from '../src/core/tracker';
import type { RunEvent } from '../src/shared/types';
import {
  BASE_SHA,
  HEAD_SHA,
  advance,
  approve,
  approveNeedsHuman,
  headAt,
  scriptedAgent,
} from './helpers';
import { labelsOf as labels, landingEnv, lastBody } from './landing-env';

const env = landingEnv();
const { setAutonomy, run, atLanding } = env;

describe('任せ方が dark で、人が見なくてよいとき', () => {
  it('承認したコミットにだけマージし、理由を Issue に書いて完了にする。作業用のコピーも片付ける', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    const ex = env.exec();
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
    // ready にしてからマージしたことは、draft を断る fake がマージできたこと自体が示す
    expect(g.pulls[0]?.draft).toBe(false);
    expect(ex.calls.indexOf('gh pr ready 7 --repo me/app')).toBeLessThan(
      ex.calls.indexOf('hop rm twin/app-1'),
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
    const ex = env.exec({ workflow: '---\nmerge:\n  verify: "true"\n---\n' });
    expect(await run(g.gh, undefined, ex.exec)).toBe('done');
    expect(g.merges).toHaveLength(1);
  });
});

describe('マージしないで本人に聞くとき', () => {
  it('承認のあとにコミットが増えていたら、マージせず、再レビューか確認かを聞く', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull({ head: headAt('2'.repeat(40)) });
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
    g.openPull({ additions: 300, deletions: 10 });
    const ex = env.exec();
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
    g.openPull({ files: ['package.json'] });
    const ex = env.exec();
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
    const ex = env.exec({
      workflow:
        '---\nmerge:\n  verify: "echo テスト 3 件が失敗 >&2; exit 1"\n---\n',
    });
    expect(await run(g.gh, undefined, ex.exec, events)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(lastBody(g)).toContain('reason=merge_blocked');
    expect(lastBody(g)).toContain('テスト 3 件が失敗');
    expect(events.map((e) => e.text).join('\n')).toContain('テスト 3 件が失敗');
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
    const ex = env.exec();
    expect(await run(g.gh, undefined, ex.exec)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(ex.calls).toContain('gh pr ready 7 --repo me/app');
    const asked = lastBody(g);
    expect(asked).toContain('1. マージする（推奨）');
    expect(asked).toContain(`head=${HEAD_SHA}`);

    env.answer(g, '1. マージする');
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
    pull.head.sha = '3'.repeat(40);
    env.answer(g, '1');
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
    expect(events.at(-1)?.text).toBe('完了しました（PR はマージしていません）');
  });

  it('承認後のコミットの確認に「もう一度レビューさせる」と答えたら、レビューに戻る', async () => {
    setAutonomy('supervised');
    const g = atLanding();
    g.openPull({ head: headAt('2'.repeat(40)) });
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

describe('マージしないという返答を、マージと読まない（実行まで通して）', () => {
  it.each([
    ['1 は不安なので、テストを足してから'],
    ['マージするのは来週まで待ってください'],
    ['1. マージする', 'すみません、やっぱりマージしないでください。3 で'],
    ['1. マージする\n念のため、テストを足して'],
  ])('%j → マージせず、実装に戻る', async (...replies: string[]) => {
    setAutonomy('supervised');
    const g = atLanding();
    g.openPull();
    expect(await run(g.gh)).toBe('escalated');
    for (const r of replies) g.reply(r);
    const { agent } = scriptedAgent([() => ({ ok: false, error: 'stop' })]);
    await run(g.gh, agent);
    expect(g.merges).toHaveLength(0);
    expect(labels(g)).toContain('twin:implementation');
    expect(labels(g)).not.toContain('twin:done');
  });
});

describe('着地の前の、承認の固定', () => {
  it('レビュアーを動かす前に HEAD を記録し、人が見るべきかと一緒に印に書く。結果共有はコードを変えない', async () => {
    setAutonomy('dark');
    const g = env.gitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/docs' },
      { name: 'twin:implementation' },
    ];
    g.openPull();
    const ex = env.exec();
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
    const g = env.gitHub();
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

  it('⑤ のレビュアーが費用の上限で止まったら、読める文で出す', async () => {
    setAutonomy('dark');
    const g = env.gitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/docs' },
      { name: 'twin:implementation' },
    ];
    const { agent } = scriptedAgent([
      advance('直した'),
      advance('確かめた'),
      () => ({
        ok: false,
        error: 'error_max_budget_usd',
        errorDetail: '詳しい理由',
      }),
    ]);
    const events: RunEvent[] = [];
    expect(await run(g.gh, agent, undefined, events)).toBe('failed');
    expect(events.map((e) => e.text).join('\n')).toContain(
      'レビュアーが失敗しました: 費用の上限に達したので、途中で止めました。上限は設定で変えられます（詳しい理由）',
    );
  });

  it('needed なのに look_at が空なら、失敗にする', async () => {
    setAutonomy('dark');
    const g = env.gitHub();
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
    const g = env.gitHub();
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
    const g = env.gitHub();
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

describe('PR がベースブランチとコンフリクトしているとき', () => {
  const CONFLICT_MARK = (base = BASE_SHA) =>
    `<!-- twin:conflict pr=7 base=${base} -->\n分身が自分で直しに戻りました`;
  const stop = () => scriptedAgent([() => ({ ok: false, error: 'stop' })]);

  it.each(['supervised', 'dark'] as const)(
    '%s: 聞かずに、ベースブランチをマージして直す指示を持って実装に戻り、Issue に書く',
    async (autonomy) => {
      setAutonomy(autonomy);
      const g = atLanding();
      g.openPull({ mergeable: false });
      const { agent, calls } = stop();
      await run(g.gh, agent);
      expect(g.merges).toHaveLength(0);
      expect(labels(g)).toContain('twin:implementation');
      expect(g.comments.map((c) => c.body).join('\n')).not.toContain(
        'twin:escalation',
      );
      expect(g.comments.map((c) => c.body).join('\n')).toContain(
        `<!-- twin:conflict pr=7 base=${BASE_SHA} -->`,
      );
      const prompt = calls[0]?.prompt ?? '';
      expect(prompt).toContain('コンフリクト');
      expect(prompt).toContain('マージ');
      expect(prompt).toContain('rebase');
      expect(prompt).toContain('force push');
      // エージェントは remote の参照を更新できないので、fetch はさせず、着地が取り込んだコミットを名指しする
      expect(prompt).not.toContain('git fetch');
      expect(prompt).toContain(`origin/main（${BASE_SHA.slice(0, 7)}）`);
      expect(prompt).toContain('git merge --abort');
    },
  );

  it('直そうとしたあともコンフリクトしていたら、同じ形では繰り返さず、聞く', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.reply(CONFLICT_MARK());
    g.openPull({ mergeable: false });
    const { agent, calls } = stop();
    expect(await run(g.gh, agent)).toBe('escalated');
    expect(calls).toHaveLength(0);
    expect(lastBody(g)).toContain('reason=merge_blocked');
    expect(lastBody(g)).toContain('自分で直すために実装へ戻りましたが');
  });

  it('ベースブランチがさらに進んだ別の状態のコンフリクトは、もう 1 回自分で直す', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.reply(CONFLICT_MARK('7'.repeat(40)));
    g.openPull({ mergeable: false });
    const { agent, calls } = stop();
    await run(g.gh, agent);
    expect(labels(g)).toContain('twin:implementation');
    expect(calls[0]?.prompt).toContain('コンフリクト');
  });

  it('同じ PR で 3 回戻ったら、ベースブランチが進んでいても、3 回戻ったと書いて聞く', async () => {
    setAutonomy('dark');
    const g = atLanding();
    for (const n of [1, 2, 3]) g.reply(CONFLICT_MARK(String(n).repeat(40)));
    g.openPull({ mergeable: false });
    const { agent, calls } = stop();
    expect(await run(g.gh, agent)).toBe('escalated');
    expect(calls).toHaveLength(0);
    expect(lastBody(g)).toContain('reason=merge_blocked');
    expect(lastBody(g)).toContain('3 回戻りましたが、まだ直っていません');
  });

  it('別の PR の印は、回数に数えない', async () => {
    setAutonomy('dark');
    const g = atLanding();
    for (const n of [1, 2, 3])
      g.reply(
        `<!-- twin:conflict pr=6 base=${String(n).repeat(40)} -->\n別の PR`,
      );
    g.openPull({ mergeable: false });
    const { agent } = stop();
    await run(g.gh, agent);
    expect(labels(g)).toContain('twin:implementation');
  });

  it('「マージする」と答えたあとにコンフリクトが見つかったら、その答えでは進めず、実装に戻る。答えそのものは新しい先頭に使い回さない（人が見るべきと言われれば聞く。基準が通れば持ち越す: test/landing-carryover.test.ts）', async () => {
    setAutonomy('supervised');
    const g = atLanding();
    g.openPull();
    const ex = env.exec();
    expect(await run(g.gh, undefined, ex.exec)).toBe('escalated');
    env.answer(g, '1. マージする');
    g.pulls[0]!.mergeable = false;
    const NEW_HEAD = '3'.repeat(40);
    g.runsBySha.set(NEW_HEAD, [{ status: 'completed', conclusion: 'success' }]);
    const { agent, calls } = scriptedAgent([
      () => {
        g.pulls[0]!.head.sha = NEW_HEAD;
        g.pulls[0]!.mergeable = true;
        ex.state.head = NEW_HEAD;
        return { output: advance('ベースを取り込んだ') };
      },
      advance('テスト OK'),
      approveNeedsHuman,
      advance('まとめ'),
    ]);
    // 直したあとの着地では、前の「マージする」を使わず、新しい先頭についてもう一度聞く
    expect(await run(g.gh, agent, ex.exec)).toBe('escalated');
    expect(calls[0]?.prompt).toContain('コンフリクト');
    expect(g.merges).toHaveLength(0);
    expect(lastBody(g)).toContain(`head=${NEW_HEAD}`);
  });

  it('Issue に印を書けなければ、実装に戻らず、実行が失敗する', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull({ mergeable: false });
    const gh: GhApi = async (method, p, body) => {
      if (
        method === 'POST' &&
        p.endsWith('/issues/1/comments') &&
        String((body as { body?: string }).body).includes('twin:conflict')
      )
        throw new Error('HTTP 500');
      return g.gh(method, p, body);
    };
    const { agent, calls } = stop();
    expect(await run(gh, agent)).toBe('failed');
    expect(calls).toHaveLength(0);
    expect(labels(g)).toContain('twin:report');
    expect(labels(g)).not.toContain('twin:implementation');
    expect(g.merges).toHaveLength(0);
  });

  it('fetch しても origin/<base> が GitHub と違うなら、直しに戻らず、印も書かずに聞く', async () => {
    const state = { originBase: '5'.repeat(40) };
    setAutonomy('dark');
    const g = atLanding();
    g.openPull({ mergeable: false });
    const ex = env.exec(state);
    const { agent, calls } = stop();
    expect(await run(g.gh, agent, ex.exec)).toBe('escalated');
    expect(calls).toHaveLength(0);
    expect(ex.calls).toContain('git fetch origin main');
    expect(lastBody(g)).toContain('reason=merge_blocked');
    expect(lastBody(g)).toContain('作業用のコピーに取り込めなかった');
    expect(g.comments.map((c) => c.body).join('\n')).not.toContain(
      'twin:conflict',
    );
  });

  it('fetch が失敗して origin/<base> が古いままなら、直しに戻らず聞く', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull({ mergeable: false });
    const ex = env.exec({ originBase: '5'.repeat(40) });
    const failing = async (...a: Parameters<typeof ex.exec>) => {
      if (a[0] === 'git' && a[1].includes('fetch')) throw new Error('network');
      return ex.exec(...a);
    };
    const { agent, calls } = stop();
    expect(await run(g.gh, agent, failing)).toBe('escalated');
    expect(calls).toHaveLength(0);
    expect(lastBody(g)).toContain('作業用のコピーに取り込めなかった');
    expect(g.comments.map((c) => c.body).join('\n')).not.toContain(
      'twin:conflict',
    );
  });

  it('fetch で origin/<base> が追いつけば、直しに戻る', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull({ mergeable: false });
    const ex = env.exec({
      originBase: '5'.repeat(40),
      afterFetchBase: BASE_SHA,
    });
    const { agent, calls } = stop();
    await run(g.gh, agent, ex.exec);
    expect(labels(g)).toContain('twin:implementation');
    expect(calls[0]?.prompt).toContain(BASE_SHA.slice(0, 7));
  });

  it('コンフリクト → 実装（新しい head を push）→ レビューのやり直し → マージ、まで通る', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull({ mergeable: false });
    const NEW_HEAD = '3'.repeat(40);
    g.runsBySha.set(NEW_HEAD, [{ status: 'completed', conclusion: 'success' }]);
    const ex = env.exec();
    const { agent, calls } = scriptedAgent([
      // 実装: ベースを取り込んで push した。PR の先頭が進み、コンフリクトが消える
      () => {
        g.pulls[0]!.head.sha = NEW_HEAD;
        g.pulls[0]!.mergeable = true;
        ex.state.head = NEW_HEAD;
        return { output: advance('ベースを取り込んだ') };
      },
      advance('テスト OK'),
      approve,
      advance('まとめ'),
    ]);
    expect(await run(g.gh, agent, ex.exec)).toBe('done');
    expect(calls[0]?.prompt).toContain('コンフリクト');
    expect(g.merges).toEqual([
      {
        number: 7,
        body: { merge_method: 'squash', sha: NEW_HEAD },
      },
    ]);
  });

  it('assist: 自分では直さず、これまで通り聞く', async () => {
    setAutonomy('assist');
    const g = atLanding();
    g.openPull({ mergeable: false });
    const { agent, calls } = stop();
    expect(await run(g.gh, agent)).toBe('escalated');
    expect(calls).toHaveLength(0);
    expect(lastBody(g)).toContain('reason=merge_blocked');
    expect(lastBody(g)).not.toContain('twin:conflict');
    expect(lastBody(g)).not.toContain('一度、自分で');
  });

  it('GitHub がまだ判定していないとき（mergeable が null）は、直さず、聞かずに、CI 待ちとは別の理由（マージできるかの判定待ち）で止まり、次の実行で続きから評価する', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull({ mergeable: null });
    const { agent, calls } = stop();
    const commentsBefore = g.comments.length;
    expect(await run(g.gh, agent)).toBe('waiting_mergeable');
    expect(calls).toHaveLength(0);
    expect(g.merges).toHaveLength(0);
    expect(g.comments).toHaveLength(commentsBefore);
  });
});
