import { describe, expect, it } from 'vitest';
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
    running: false,
    ciWaiting: false,
    pullRequests: [],
    askReason: undefined,
    ...over,
  });

describe('ticketStatus（いまの状況。本体が知っている事実だけから、決まった言い回しで作る）', () => {
  it('振り分け前: 動いていない / 動いている', () => {
    const t = ticket({ kind: undefined, stage: 'problem' });
    expect(status({ ticket: t })).toBe(
      'まだ振り分け前で、分身は動いていません。あなたに聞くことは今はありません。',
    );
    expect(status({ ticket: t, running: true })).toBe(
      'いま分身が、種類を振り分けています。あなたに聞くことは今はありません。',
    );
  });

  it('実行中: いまの駅と、聞くことが無いこと', () => {
    expect(status({ running: true })).toBe(
      'いまは実装の駅で、分身が進めています。あなたに聞くことは今はありません。',
    );
  });

  it('調査は駅の名前を動詞で言う', () => {
    expect(
      status({
        ticket: ticket({ kind: 'investigation', stage: 'problem' }),
        running: true,
      }),
    ).toContain('いまは調べるの駅で');
  });

  it('途中で止まっている / CI を待っている', () => {
    expect(status({ ticket: ticket({ stage: 'review' }) })).toBe(
      'いまはレビューの駅で止まっていて、分身は動いていません。あなたに聞くことは今はありません。',
    );
    expect(status({ ciWaiting: true })).toBe(
      'いまは実装の駅で、CI の結果を待っています。あなたに聞くことは今はありません。',
    );
  });

  it('PR は、下書き・レビュー待ち（CI つき）・マージ済み・閉じた、を言う。作業中の PR を先に言う', () => {
    expect(
      status({ pullRequests: [pr({ state: 'draft' })], running: true }),
    ).toContain('PR #30 は下書きです。');
    expect(
      status({
        pullRequests: [pr({ checks: 'passing' })],
        running: true,
      }),
    ).toContain('PR #30 はレビュー待ちで、CI は通っています。');
    expect(
      status({ pullRequests: [pr({ checks: 'failing' })], running: true }),
    ).toContain('CI は失敗しています。');
    expect(
      status({ pullRequests: [pr({ checks: 'pending' })], running: true }),
    ).toContain('CI はまだ動いています。');
    expect(
      status({
        pullRequests: [pr({ number: 1, state: 'closed' }), pr({ number: 2 })],
        running: true,
      }),
    ).toContain('PR #2 はレビュー待ちです。');
    expect(
      status({ pullRequests: [pr({ state: 'closed' })], running: true }),
    ).toContain('PR #30 は閉じています。');
  });

  it('本人の返答待ち: 聞いている種類（マージ / 許可 / 判断）を言う', () => {
    const t = ticket({ stage: 'review', needsHuman: true });
    const prs = [pr({ checks: 'passing' })];
    expect(status({ ticket: t, pullRequests: prs, askReason: 'merge' })).toBe(
      'いまはレビューの駅で、あなたの返事を待っています。PR #30 はレビュー待ちで、CI は通っています。あなたに聞いているのは、マージしてよいかです。',
    );
    expect(status({ ticket: t, askReason: 'deploy' })).toBe(
      'いまはレビューの駅で、あなたの返事を待っています。あなたに聞いているのは、操作を許可してよいかです。',
    );
    expect(status({ ticket: t, askReason: 'agent' })).toBe(
      'いまはレビューの駅で、あなたの返事を待っています。あなたに聞いているのは、分身が進められない点の判断です。',
    );
  });

  it('返答待ちでも、相談がまだ読めていなければ種類は言わない（聞くことが無いとも言わない）', () => {
    expect(status({ ticket: ticket({ needsHuman: true }) })).toBe(
      'いまは実装の駅で、あなたの返事を待っています。',
    );
  });

  it('実行中は、ラベルが残っていても返答待ちとして言わない', () => {
    expect(
      status({
        ticket: ticket({ needsHuman: true }),
        running: true,
        askReason: 'merge',
      }),
    ).toBe(
      'いまは実装の駅で、分身が進めています。あなたに聞くことは今はありません。',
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

  it('手順に無い駅にいても、その駅の名前で言う', () => {
    expect(
      status({
        ticket: ticket({ stage: 'solutions', route: ['problem', 'done'] }),
      }),
    ).toContain('いまは解決策の駅で止まっていて');
  });
});
