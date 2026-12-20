import { describe, expect, it } from 'vitest';
import {
  commentAuthorLabel,
  shortTime,
  summarizeJourney,
} from '../src/renderer/journey';
import { escalationComment } from '../src/core/prompts';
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
  it('分身がしたことを、内部のステージ名でなく言葉で短い行にする', () => {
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
          {
            createdAt: at(0, 18),
            body: escalationComment('e-1', 'external_send', {
              headline: 'package のエラーをどう取るか',
              background: 'b',
              question: 'q',
              options: [],
              look_at: [],
            }),
          },
        ),
      ],
      [pr()],
    );
    expect(lines).toEqual([
      '記載の修正として受けた',
      '実装: PR #5（下書き、+1 −0）を作成',
      'AI レビュー: 承認',
      'レビューで止まっています: package のエラーをどう取るか（0:18 から待っています）',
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

  it('手順を広げたときは 1 行足し、レビューの指摘と承認を数える。完了を書く', () => {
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
        comment('review', { gate: 'review', verdict: 'revise', round: '1' }),
      ],
      [
        pr({ state: 'open', number: 7 }),
        pr({ number: 8, state: 'merged', additions: 10, deletions: 2 }),
      ],
    );
    expect(lines).toEqual([
      '機能として受けた',
      '種類を「機能」に広げた',
      '実装: PR #7（開いている、+1 −0）、PR #8（マージ済み、+10 −2）',
      'AI レビュー: 要修正 → 承認 → 要修正',
    ]);
  });

  it('PR のコンフリクトを自分で直しに戻ったことを書く', () => {
    const lines = summarizeJourney(
      ticket({ needsHuman: false }),
      [comment('conflict', { pr: '5', base: 'a'.repeat(40) })],
      [pr()],
    );
    expect(lines).toContain('PR のコンフリクトを、分身が自分で直しに戻った');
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
    expect(commentAuthorLabel(comment('triage'))).toBe('分身 · 振り分け');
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

describe('summarizeJourney の言い方', () => {
  const invest = ticket({
    kind: 'investigation',
    route: ['problem', 'report', 'done'],
    needsHuman: false,
    stage: 'problem',
  });
  it('調査は、コードを変えず報告だけすると言う', () => {
    expect(summarizeJourney(invest, [], [])).toEqual([
      '調査として受けた（コードは変えず、報告だけする）',
    ]);
  });
  it('調査の完了にマージは出さない。報告を書いたら 1 行足す', () => {
    const esc = comment(
      'escalation',
      { id: 'e' },
      { createdAt: at(1, 5), body: 'headline なし' },
    );
    expect(
      summarizeJourney({ ...invest, needsHuman: true }, [esc], []).at(-1),
    ).toBe('課題で止まっています（1:05 から待っています）');
    const done = summarizeJourney(
      { ...invest, stage: 'done' },
      [comment('stage', { stage: 'report', outcome: 'advance' })],
      [],
    );
    expect(done).toEqual([
      '調査として受けた（コードは変えず、報告だけする）',
      '調査の報告を Issue にコメントした',
    ]);
  });
  it('マージの確認で止まっているときの「マージ待ち」は、頭の状況の文が言うので並べない。マージしたら、どの PR かを言う', () => {
    const route = ['implementation', 'review', 'report', 'done'] as const;
    const waiting = summarizeJourney(
      ticket({ route: [...route], stage: 'report', needsHuman: true }),
      [comment('escalation', { id: 'e', reason: 'merge', head: 'abc' })],
      [],
    );
    expect(waiting).toEqual(['記載の修正として受けた']);
    const merged = summarizeJourney(
      ticket({ route: [...route], stage: 'done', needsHuman: false }),
      [comment('merged', { pr: '7', sha: 'abc' })],
      [pr({ number: 7, state: 'merged' })],
    );
    expect(merged.at(-1)).toBe('マージ: PR #7 をマージしました');
    expect(merged.join('\n')).not.toContain('マージはあなたが行います');
  });
  it('マージの選択肢が無い merge_blocked は、マージ待ちとは言わず、止まっていると言う', () => {
    const lines = summarizeJourney(
      ticket({
        route: ['implementation', 'review', 'report', 'done'],
        stage: 'report',
        needsHuman: true,
      }),
      [comment('escalation', { id: 'e', reason: 'merge_blocked' })],
      [],
    );
    expect(lines.join('\n')).not.toContain('マージ待ち');
    expect(lines.at(-1)).toContain('共有で止まっています');
  });
  it('完了と、CI の結果待ちは、頭の状況の文が言うので、この一覧には並べない', () => {
    const t = ticket({
      kind: undefined,
      route: ['implementation', 'report', 'done'],
    });
    expect(
      summarizeJourney({ ...t, stage: 'done', needsHuman: false }, [], []),
    ).toEqual([]);
    expect(
      summarizeJourney({ ...t, stage: 'report', needsHuman: false }, [], []),
    ).toEqual([]);
  });
  it('どの行にも円数字と内部の用語を出さない', () => {
    const lines = summarizeJourney(
      ticket(),
      [comment('triage', { kind: 'docs' })],
      [pr()],
    );
    expect(lines.join('\n')).not.toMatch(/[①-⑥]|省略|済んだ|中に停止/);
  });
});
