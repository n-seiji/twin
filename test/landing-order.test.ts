import { describe, expect, it } from 'vitest';
import type { RunEvent } from '../src/shared/types';
import { HEAD_SHA, approveNeedsHuman, scriptedAgent } from './helpers';
import { labelsOf as labels, landingEnv, lastBody } from './landing-env';

const env = landingEnv();
const { setAutonomy, run, atLanding } = env;
const VERIFY = '---\nmerge:\n  verify: "true"\n---\n';
const adds = (calls: string[]) =>
  calls.filter((c) => c.startsWith('git worktree add')).length;
const text = (events: RunEvent[]) => events.map((e) => e.text).join('\n');

describe('I-3: 確認コマンド（merge.verify）は、PR のコードを動かすので、本人が見てから動かす', () => {
  it('supervised: 本人に聞くあいだは動かさない。聞くときに、答えたあとに動かすと伝える', async () => {
    setAutonomy('supervised');
    const g = atLanding();
    g.openPull();
    const ex = env.exec({ workflow: VERIFY });
    expect(await run(g.gh, undefined, ex.exec)).toBe('escalated');
    expect(adds(ex.calls)).toBe(0);
    expect(lastBody(g)).toContain('reason=merge ');
    expect(lastBody(g)).toContain('答えたあとに動かします');
    expect(lastBody(g)).not.toContain('確認も通っている');
  });

  it('assist でも同じ（聞くあいだは動かさない）', async () => {
    setAutonomy('assist');
    const g = atLanding();
    g.openPull();
    const ex = env.exec({ workflow: VERIFY });
    expect(await run(g.gh, undefined, ex.exec)).toBe('escalated');
    expect(adds(ex.calls)).toBe(0);
  });

  it('supervised: 「マージする」と答えたあとに動かし、通ればマージする', async () => {
    setAutonomy('supervised');
    const g = atLanding();
    g.openPull();
    expect(
      await run(g.gh, undefined, env.exec({ workflow: VERIFY }).exec),
    ).toBe('escalated');
    env.answer(g, '1. マージする');
    const ex = env.exec({ workflow: VERIFY });
    expect(await run(g.gh, undefined, ex.exec)).toBe('done');
    expect(adds(ex.calls)).toBe(1);
    expect(g.merges).toHaveLength(1);
  });

  it('supervised: 答えたあとの確認が失敗したら、マージせず、出力の終わりを添えて聞く', async () => {
    setAutonomy('supervised');
    const g = atLanding();
    g.openPull();
    const wf = '---\nmerge:\n  verify: "echo 型が通らない >&2; exit 1"\n---\n';
    expect(await run(g.gh, undefined, env.exec({ workflow: wf }).exec)).toBe(
      'escalated',
    );
    env.answer(g, '1. マージする');
    expect(await run(g.gh, undefined, env.exec({ workflow: wf }).exec)).toBe(
      'escalated',
    );
    expect(g.merges).toHaveLength(0);
    expect(lastBody(g)).toContain('reason=merge_blocked');
    expect(lastBody(g)).toContain('型が通らない');
  });

  it('dark で人が要らないと決まれば、マージの前に動かす', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    const ex = env.exec({ workflow: VERIFY });
    expect(await run(g.gh, undefined, ex.exec)).toBe('done');
    expect(adds(ex.calls)).toBe(1);
  });

  it('dark でも、人が見るべきなら、聞くあいだは動かさない', async () => {
    setAutonomy('dark');
    const g = atLanding(approveNeedsHuman);
    g.openPull();
    const ex = env.exec({ workflow: VERIFY });
    expect(await run(g.gh, undefined, ex.exec)).toBe('escalated');
    expect(adds(ex.calls)).toBe(0);
  });

  it('GitHub のチェックを先に読む: 失敗していれば、確認コマンドは動かさない', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    g.checkRuns[0] = { status: 'completed', conclusion: 'failure' };
    const ex = env.exec({ workflow: VERIFY });
    expect(await run(g.gh, undefined, ex.exec)).toBe('escalated');
    expect(adds(ex.calls)).toBe(0);
  });

  it('CI 待ちで何度再開しても、確認コマンド（依存の入れ直しを含む）は動かさない', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    g.checkRuns[0] = { status: 'in_progress', conclusion: null };
    const ex = env.exec({ workflow: VERIFY });
    for (let i = 0; i < 3; i++)
      expect(await run(g.gh, undefined, ex.exec)).toBe('waiting_ci');
    expect(adds(ex.calls)).toBe(0);
  });

  it('確認が通ったあとマージに失敗して再開しても、同じコミットでは確認をやり直さない', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    let failMerge = true;
    const gh: typeof g.gh = async (m, p, b) => {
      if (m === 'PUT' && p.endsWith('/merge') && failMerge) {
        failMerge = false;
        throw new Error('gh api PUT merge: 502');
      }
      return g.gh(m, p, b);
    };
    const ex = env.exec({ workflow: VERIFY });
    expect(await run(gh, undefined, ex.exec)).toBe('failed');
    expect(adds(ex.calls)).toBe(1);
    expect(await run(gh, undefined, ex.exec)).toBe('done');
    expect(adds(ex.calls)).toBe(1);
    expect(env.home.readJsonl('state/verified.jsonl')).toEqual([
      expect.objectContaining({ ticket: 'me/app#1', head: HEAD_SHA }),
    ]);
  });

  it.each([
    ['確認コマンドが変わった', { ticket: 'me/app#1', verify: 'echo old' }],
    ['別のチケットの記録', { ticket: 'me/other#9', verify: 'true' }],
  ])(
    '記録が合わなければ（%s）、同じコミットでも確認をやり直す',
    async (_n, rec) => {
      setAutonomy('dark');
      const g = atLanding();
      g.openPull();
      env.home.appendJsonl('state/verified.jsonl', { head: HEAD_SHA, ...rec });
      const ex = env.exec({ workflow: VERIFY });
      expect(await run(g.gh, undefined, ex.exec)).toBe('done');
      expect(adds(ex.calls)).toBe(1);
    },
  );

  it('確認が失敗したコミットは、記録しない（直さずに再実行しても、もう一度動かす）', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    const ex = env.exec({
      workflow: '---\nmerge:\n  verify: "exit 1"\n---\n',
    });
    await run(g.gh, undefined, ex.exec);
    expect(env.home.readJsonl('state/verified.jsonl')).toEqual([]);
  });
});

describe('I-2: GitHub に書かれた「マージする」では、エージェントを動かさず、アプリで答えるよう頼む', () => {
  const askedOnce = async () => {
    setAutonomy('supervised');
    const g = atLanding();
    g.openPull();
    expect(await run(g.gh)).toBe('escalated');
    return g;
  };

  it('実装に戻さず、費用をかけずに、同じコミットのマージの確認を 1 回だけ出す', async () => {
    const g = await askedOnce();
    g.reply('1. マージする');
    const { agent, calls } = scriptedAgent([]);
    const events: RunEvent[] = [];
    expect(await run(g.gh, agent, undefined, events)).toBe('escalated');
    expect(calls).toHaveLength(0);
    expect(g.merges).toHaveLength(0);
    expect(labels(g)).not.toContain('twin:implementation');
    const body = lastBody(g);
    expect(body).toContain('reason=merge ');
    expect(body).toContain(`head=${HEAD_SHA}`);
    expect(body).toContain('アプリ');
    expect(text(events)).toContain('アプリ');
    expect(env.home.readJsonl('state/consultations.jsonl')).toHaveLength(2);
  });

  it('続けて実行しても、同じ確認を繰り返さない（待つだけ）', async () => {
    const g = await askedOnce();
    g.reply('1. マージする');
    await run(g.gh, scriptedAgent([]).agent);
    const posted = g.comments.length;
    const { agent, calls } = scriptedAgent([]);
    expect(await run(g.gh, agent)).toBe('waiting');
    expect(g.comments).toHaveLength(posted);
    expect(calls).toHaveLength(0);
  });

  it('その確認にアプリで答えれば、マージする', async () => {
    const g = await askedOnce();
    g.reply('1. マージする');
    await run(g.gh, scriptedAgent([]).agent);
    env.answer(g, '1. マージする');
    expect(await run(g.gh)).toBe('done');
    expect(g.merges).toHaveLength(1);
  });

  it('直してほしい点（GitHub に書いたもの）は、これまでどおり実装に戻す', async () => {
    const g = await askedOnce();
    g.reply('3 は違う。ログイン画面の文言を直して');
    const { agent, calls } = scriptedAgent([
      () => ({ ok: false, error: 'stop' }),
    ]);
    await run(g.gh, agent);
    expect(calls).toHaveLength(1);
    expect(labels(g)).toContain('twin:implementation');
  });

  describe('アプリで答えたが、答えの記録が残らなかったとき', () => {
    const PENDING = {
      ticket: 'me/app#1',
      pendingId: 'p1',
      text: '1. マージする',
    };
    const at = (g: ReturnType<typeof atLanding>, shift = 0) =>
      new Date(Date.parse(g.comments.at(-1)!.created_at) + shift).toISOString();

    it('答える前に書いた「途中」の記録と、同じ文面・同じ確認・時間の中の返信なら、アプリの答えとして読む', async () => {
      const g = await askedOnce();
      const consult = g.comments.at(-1)!;
      env.home.appendJsonl('state/answers.jsonl', {
        ...PENDING,
        consultationCommentId: consult.id,
        at: at(g),
      });
      g.reply('1. マージする');
      expect(await run(g.gh)).toBe('done');
      expect(g.merges).toHaveLength(1);
    });

    it.each([
      ['文面が違う', { text: '1' }],
      ['別の確認への答え', { consultationCommentId: 999 }],
      ['時間の外（古い）', { shift: -3 * 60 * 60 * 1000 }],
    ])('%s なら、読まない', async (_n, over) => {
      const g = await askedOnce();
      const { shift, ...rest } = over as {
        shift?: number;
        text?: string;
        consultationCommentId?: number;
      };
      env.home.appendJsonl('state/answers.jsonl', {
        ...PENDING,
        consultationCommentId: g.comments.at(-1)!.id,
        at: at(g, shift ?? 0),
        ...rest,
      });
      g.reply('1. マージする');
      const { agent, calls } = scriptedAgent([]);
      expect(await run(g.gh, agent)).toBe('escalated');
      expect(g.merges).toHaveLength(0);
      expect(calls).toHaveLength(0);
    });

    it('投稿済みの表示の印だけで、新しい返答をマージの承認にしない', async () => {
      const g = await askedOnce();
      const consultationCommentId = g.comments.at(-1)!.id;
      env.home.appendJsonl('state/answers.jsonl', {
        ...PENDING,
        consultationCommentId,
        at: at(g),
        requireCommentId: true,
      });
      env.home.appendJsonl('state/answer-marks.jsonl', {
        ticket: PENDING.ticket,
        consultationCommentId,
        kind: 'posted',
      });
      g.reply('1. マージする');
      expect(await run(g.gh)).toBe('escalated');
      expect(g.merges).toHaveLength(0);
    });

    it('途中の記録が完了済み（別のコメントで記録された）なら、同じ文面の別の返信は読まない', async () => {
      const g = await askedOnce();
      const consult = g.comments.at(-1)!;
      env.home.appendJsonl('state/answers.jsonl', {
        ...PENDING,
        consultationCommentId: consult.id,
        at: at(g),
      });
      env.home.appendJsonl('state/answers.jsonl', {
        ticket: 'me/app#1',
        commentId: 777,
        consultationCommentId: consult.id,
        pendingId: 'p1',
      });
      g.reply('1. マージする');
      expect(await run(g.gh, scriptedAgent([]).agent)).toBe('escalated');
      expect(g.merges).toHaveLength(0);
    });
  });
});
