import { describe, expect, it } from 'vitest';
import { reviewEntryLabel } from '../src/renderer/review-entry';
import type { PullRequest, Stage, Ticket } from '../src/shared/types';

const ticket = (over: Partial<Ticket> = {}): Ticket =>
  ({
    id: 'me/app#1',
    state: 'open',
    stage: 'review',
    kind: 'feature',
    route: [
      'problem',
      'solutions',
      'selection',
      'implementation',
      'review',
      'report',
      'done',
    ] as Stage[],
    ...over,
  }) as Ticket;
const pr = (state: PullRequest['state'], number = 51): PullRequest =>
  ({ number, state }) as PullRequest;

describe('「PR を見る」を出すか', () => {
  it('開いている PR（下書きを含む）があれば、その番号つきで出す', () => {
    expect(reviewEntryLabel(ticket(), [pr('open')])).toBe('PR #51 を見る');
    expect(
      reviewEntryLabel(ticket({ stage: 'report' }), [pr('draft', 7)]),
    ).toBe('PR #7 を見る');
  });

  it('マージ済みの PR だけなら、見るものは無い', () => {
    expect(
      reviewEntryLabel(ticket({ stage: 'done' }), [pr('merged')]),
    ).toBeUndefined();
  });

  it('PR がまだ無くても、レビューまで進んだ作業ブランチなら「変更を見る」', () => {
    expect(reviewEntryLabel(ticket(), [])).toBe('変更を見る');
    expect(reviewEntryLabel(ticket({ stage: 'report' }), [])).toBe(
      '変更を見る',
    );
  });

  it('レビューの前、完了、閉じたチケット、調査（変更しない）、手順にレビューが無いものでは出さない', () => {
    expect(
      reviewEntryLabel(ticket({ stage: 'implementation' }), []),
    ).toBeUndefined();
    expect(reviewEntryLabel(ticket({ stage: 'done' }), [])).toBeUndefined();
    expect(reviewEntryLabel(ticket({ state: 'closed' }), [])).toBeUndefined();
    expect(
      reviewEntryLabel(ticket({ kind: 'investigation' }), []),
    ).toBeUndefined();
    expect(
      reviewEntryLabel(
        ticket({ route: ['problem', 'implementation', 'done'] }),
        [],
      ),
    ).toBeUndefined();
  });

  it('閉じた PR だけのときは、ブランチの変更が残っているか分からないので、出さない', () => {
    expect(reviewEntryLabel(ticket(), [pr('closed')])).toBeUndefined();
  });
});
