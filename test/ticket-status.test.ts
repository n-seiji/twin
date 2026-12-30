import { describe, expect, it } from 'vitest';
import { stationName } from '../src/renderer/home';
import { ticketStatus, type StatusInput } from '../src/renderer/ticket-status';
import type { PullRequest, Ticket } from '../src/shared/types';

const ticket = (over: Partial<Ticket> = {}): Ticket => ({
  id: 'me/app#3',
  repo: 'me/app',
  number: 3,
  title: 't',
  body: '',
  author: 'me',
  url: 'u',
  state: 'open',
  labels: [],
  stage: 'implementation',
  kind: 'bug',
  route: ['problem', 'implementation', 'review', 'report', 'done'],
  needsHuman: false,
  updatedAt: '2026-12-07T00:00:00Z',
  ...over,
});
const pr = (over: Partial<PullRequest> = {}): PullRequest => ({
  repo: 'me/app',
  number: 30,
  title: 'p',
  url: 'u',
  state: 'open',
  body: '',
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  checks: 'none',
  updatedAt: '2026-12-07T00:00:00Z',
  ...over,
});
const status = (over: Partial<StatusInput> = {}) =>
  ticketStatus({
    ticket: ticket(),
    phase: undefined,
    autoWait: undefined,
    pullRequests: [],
    askReason: undefined,
    answered: false,
    ...over,
  });

describe('ticketStatus（いまの状況。本体が知っている事実だけから、決まった言い回しで作る）', () => {
  it('振り分け前: 動いていない / 動いている', () => {
    const t = ticket({ kind: undefined, stage: 'problem' });
    expect(status({ ticket: t })).toBe(
      'まだ振り分け前で、分身は動いていません。あなたに聞くことは今はありません。',
    );
    expect(status({ ticket: t, phase: 'running' })).toBe(
      'いま分身が、種類を振り分けています。あなたに聞くことは今はありません。',
    );
  });

  it('実行中: いまの段階と、聞くことが無いこと', () => {
    expect(status({ phase: 'running' })).toBe(
      'いまは実装の段階で、分身が進めています。あなたに聞くことは今はありません。',
    );
  });

  it('調査は段階の名前を動詞で言う', () => {
    expect(
      status({
        ticket: ticket({ kind: 'investigation', stage: 'problem' }),
        phase: 'running',
      }),
    ).toContain('いまは調査の段階で');
    expect(
      status({
        ticket: ticket({ kind: 'investigation', stage: 'report' }),
        phase: 'running',
      }),
    ).toContain('いまは報告の段階で');
    // 画面の見出しは動詞のまま（文の中だけ名詞にする）
    expect(stationName('problem', 'investigation')).toBe('調べる');
  });

  it('途中で止まっている / CI を待っている', () => {
    expect(status({ ticket: ticket({ stage: 'review' }) })).toBe(
      'いまはレビューの段階で止まっていて、分身は動いていません。あなたに聞くことは今はありません。',
    );
    expect(status({ autoWait: 'ci' })).toBe(
      'いまは実装の段階で、CI の結果を待っています。あなたに聞くことは今はありません。',
    );
  });

  it('PR は、下書き・開いている（CI つき）・マージ済み・閉じた、を言う。開いている PR を「レビュー待ち」とは言わない。作業中の PR を先に言う', () => {
    expect(
      status({ pullRequests: [pr({ state: 'draft' })], phase: 'running' }),
    ).toContain('PR #30 は下書きです。');
    expect(
      status({
        pullRequests: [pr({ checks: 'passing' })],
        phase: 'running',
      }),
    ).toContain('PR #30 は開いていて、CI は通っています。');
    expect(
      status({ pullRequests: [pr({ checks: 'failing' })], phase: 'running' }),
    ).toContain('CI は失敗しています。');
    expect(
      status({ pullRequests: [pr({ checks: 'pending' })], phase: 'running' }),
    ).toContain('CI はまだ動いています。');
    expect(
      status({
        pullRequests: [pr({ number: 1, state: 'closed' }), pr({ number: 2 })],
        phase: 'running',
      }),
    ).toContain('PR #2 は開いています。');
    expect(
      status({ pullRequests: [pr({ state: 'closed' })], phase: 'running' }),
    ).toContain('PR #30 は閉じています。');
  });

  it('PR が複数あるときは、開いている・下書き、マージ済み、閉じた、の順で選ぶ', () => {
    const merged = pr({ number: 1, state: 'merged' });
    const closed = pr({ number: 2, state: 'closed' });
    const done = ticket({ stage: 'done' });
    expect(status({ ticket: done, pullRequests: [merged, closed] })).toBe(
      '完了しています。PR #1 はマージ済みです。',
    );
    expect(status({ ticket: done, pullRequests: [closed, merged] })).toBe(
      '完了しています。PR #1 はマージ済みです。',
    );
    expect(
      status({ pullRequests: [merged, pr({ number: 3 })], phase: 'running' }),
    ).toContain('PR #3 は開いています。');
  });

  it('本人の返答待ち: 聞いている種類（マージ / 許可 / 判断）を言う', () => {
    const t = ticket({ stage: 'review', needsHuman: true });
    const prs = [pr({ checks: 'passing' })];
    expect(status({ ticket: t, pullRequests: prs, askReason: 'merge' })).toBe(
      'いまはレビューの段階で、あなたの返事を待っています。PR #30 は開いていて、CI は通っています。あなたに聞いているのは、マージしてよいかです。',
    );
    expect(status({ ticket: t, askReason: 'deploy' })).toBe(
      'いまはレビューの段階で、あなたの返事を待っています。あなたに聞いているのは、操作を許可してよいかです。',
    );
    expect(status({ ticket: t, askReason: 'agent' })).toBe(
      'いまはレビューの段階で、あなたの返事を待っています。あなたに聞いているのは、分身が進められない点の判断です。',
    );
  });

  it('返答待ちでも、相談がまだ読めていなければ種類は言わない（聞くことが無いとも言わない）', () => {
    expect(status({ ticket: ticket({ needsHuman: true }) })).toBe(
      'いまは実装の段階で、あなたの返事を待っています。',
    );
  });

  it('答えを渡した後（実行が始まる前）は、返事を待っているとも聞いているとも言わない', () => {
    const t = ticket({ stage: 'review', needsHuman: true });
    expect(
      status({
        ticket: t,
        askReason: 'merge',
        answered: true,
        pullRequests: [pr({ checks: 'passing' })],
      }),
    ).toBe(
      'いまはレビューの段階で、返事を受け取りました。分身はまだ続きを始めていません（「続きを進める」で始められます）。PR #30 は開いていて、CI は通っています。',
    );
  });

  it('マージできるかの判定待ちは、CI 待ちと言い分ける', () => {
    expect(status({ autoWait: 'mergeable' })).toBe(
      'いまは実装の段階で、マージできるかの判定を待っています。あなたに聞くことは今はありません。',
    );
  });

  it('順番待ちは、動いているとも、返答待ちとも言わない（返答は送り済み）', () => {
    expect(
      status({
        ticket: ticket({ needsHuman: true }),
        phase: 'queued',
        askReason: 'merge',
      }),
    ).toBe(
      'いまは実装の段階で、順番を待っています（ほかのチケットが終わると始まります）。あなたに聞くことは今はありません。',
    );
  });

  it('実行中は、ラベルが残っていても返答待ちとして言わない', () => {
    expect(
      status({
        ticket: ticket({ needsHuman: true }),
        phase: 'running',
        askReason: 'merge',
      }),
    ).toBe(
      'いまは実装の段階で、分身が進めています。あなたに聞くことは今はありません。',
    );
  });

  it('完了 / 閉じた: 聞くことは言わず、PR の結末を言う', () => {
    expect(
      status({
        ticket: ticket({ stage: 'done' }),
        pullRequests: [pr({ state: 'merged' })],
      }),
    ).toBe('完了しています。PR #30 はマージ済みです。');
    expect(
      status({ ticket: ticket({ stage: 'done' }), pullRequests: [] }),
    ).toBe('完了しています。');
    expect(
      status({ ticket: ticket({ state: 'closed', needsHuman: true }) }),
    ).toBe('この Issue は閉じています。');
  });

  it('手順に無い段階にいても、その段階の名前で言う', () => {
    expect(
      status({
        ticket: ticket({ stage: 'solutions', route: ['problem', 'done'] }),
      }),
    ).toContain('いまは解決策の段階で止まっていて');
  });
});

describe('ticketStatus: 閉じた PR の相談', () => {
  it('閉じた PR のマージ確認は、マージしてよいかとは聞かない', () => {
    const text = status({
      ticket: ticket({ needsHuman: true }),
      pullRequests: [pr({ number: 14, state: 'closed' })],
      askReason: 'merge',
      closedPr: true,
    });
    expect(text).toContain('PR #14 は閉じています。');
    expect(text).toContain(
      'あなたに聞いているのは、閉じた PR のチケットをどうするかです。',
    );
    expect(text).not.toContain('マージしてよいか');
  });
  it('closedPr でなければ、今のまま', () => {
    expect(
      status({
        ticket: ticket({ needsHuman: true }),
        pullRequests: [pr({ state: 'open' })],
        askReason: 'merge',
      }),
    ).toContain('マージしてよいかです');
  });
});
