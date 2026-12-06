import { describe, expect, it } from 'vitest';
import {
  commentAuthorLabel,
  shortTime,
  summarizeJourney,
} from '../src/renderer/journey';
import type { PullRequest, Ticket, TicketComment } from '../src/shared/types';

const at = (h: number, m: number) => new Date(2026, 11, 7, h, m).toISOString();
const comment = (
  kind: string | undefined,
  attrs: Record<string, string> = {},
  over: Partial<TicketComment> = {},
): TicketComment => ({
  id: 1,
  author: 'me',
  body: '',
  url: 'u',
  createdAt: at(0, 0),
  byTwin: kind !== undefined,
  marker: kind ? { kind, attrs } : undefined,
  thumbsUp: 0,
  thumbsDown: 0,
  ...over,
});
const ticket = (over: Partial<Ticket> = {}): Ticket => ({
  id: 'me/app#3',
  repo: 'me/app',
  number: 3,
  title: 't',
  body: '',
  url: 'u',
  state: 'open',
  labels: [],
  stage: 'review',
  kind: 'docs',
  route: ['problem', 'implementation', 'review', 'report', 'done'],
  needsHuman: true,
  updatedAt: at(0, 18),
  ...over,
});
const pr = (over: Partial<PullRequest> = {}): PullRequest => ({
  repo: 'me/app',
  number: 5,
  title: 'x',
  url: 'u',
  state: 'draft',
  body: '',
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  checks: 'none',
  updatedAt: at(0, 10),
  ...over,
});

describe('summarizeJourney', () => {
  it('種類と省いたステージ、PR、止まっている理由と時刻を短い行にする', () => {
    const lines = summarizeJourney(
      ticket(),
      [
        comment('triage', { kind: 'docs' }),
        comment('stage', { stage: 'problem', outcome: 'advance' }),
        comment('stage', { stage: 'implementation', outcome: 'advance' }),
        comment('review', { gate: 'review', verdict: 'approve', round: '1' }),
        comment(
          'escalation',
          { id: 'e-1', reason: 'external_send' },
          { createdAt: at(0, 18) },
        ),
      ],
      [pr()],
    );
    expect(lines).toEqual([
      '種類: 記載の修正（解決策と選択は省略）',
      '済んだ: 課題 → 実装',
      '実装: PR #5（下書き、+1 −0）を作成',
      'AI レビュー: 承認 1 回',
      'レビュー中に停止: あなたの判断待ち（0:18）',
    ]);
  });

  it('種類が未判定で、何も起きていなければ空', () => {
    expect(
      summarizeJourney(
        ticket({ kind: undefined, needsHuman: false, stage: 'problem' }),
        [],
        [],
      ),
    ).toEqual([]);
  });

  it('手順を広げたときは 1 行足し、レビューの指摘と承認を数える。完了ならマージ待ちを書く', () => {
    const lines = summarizeJourney(
      ticket({
        kind: 'feature',
        route: [
          'problem',
          'solutions',
          'selection',
          'implementation',
          'review',
          'report',
          'done',
        ],
        needsHuman: false,
        stage: 'done',
      }),
      [
        comment('route', { kind: 'feature' }),
        comment('review', { gate: 'review', verdict: 'revise', round: '1' }),
        comment('review', { gate: 'review', verdict: 'approve', round: '2' }),
      ],
      [
        pr({ state: 'open', number: 7 }),
        pr({ number: 8, state: 'merged', additions: 10, deletions: 2 }),
      ],
    );
    expect(lines).toEqual([
      '種類: 機能',
      '手順を「機能」に広げた',
      '実装: PR #7（レビュー待ち、+1 −0）、PR #8（マージ済み、+10 −2）',
      'AI レビュー: 承認 1 回、要修正 1 回',
      '完了: マージはあなたが行います',
    ]);
  });

  it('6 行を超えない', () => {
    expect(summarizeJourney(ticket(), [], [pr()]).length).toBeLessThanOrEqual(
      6,
    );
  });
});

describe('commentAuthorLabel', () => {
  it('分身のコメントは「分身 · 種類」。ステージは日本語の呼び名', () => {
    expect(commentAuthorLabel(comment('stage', { stage: 'problem' }))).toBe(
      '分身 · 課題',
    );
    expect(commentAuthorLabel(comment('decision'))).toBe('分身 · 判断');
    expect(commentAuthorLabel(comment('review'))).toBe('分身 · AI レビュー');
    expect(commentAuthorLabel(comment('escalation'))).toBe('分身 · 相談');
    expect(commentAuthorLabel(comment('triage'))).toBe('分身 · 仕分け');
    expect(commentAuthorLabel(comment('route'))).toBe('分身 · 経路の変更');
  });
  it('人のコメントは @名前、知らない種類は「分身」だけ', () => {
    expect(
      commentAuthorLabel(comment(undefined, {}, { author: 'n-seiji' })),
    ).toBe('@n-seiji');
    expect(commentAuthorLabel(comment('mystery'))).toBe('分身');
  });
});

describe('shortTime', () => {
  it('月/日 時:分', () => {
    expect(shortTime(at(0, 16))).toBe('12/7 0:16');
    expect(shortTime(at(13, 5))).toBe('12/7 13:05');
  });
});
