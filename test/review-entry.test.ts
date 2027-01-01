import { describe, expect, it, vi } from 'vitest';
import {
  reviewEntryButton,
  reviewEntryLabel,
} from '../src/renderer/review-entry';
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

it('「PR を見る」は、作り直しても同じ PR なら同じキー、別の PR なら別のキーを持つ', () => {
  const attrs: Record<string, string>[] = [];
  vi.stubGlobal('document', {
    createElement: () => {
      const own: Record<string, string> = {};
      attrs.push(own);
      return {
        append() {},
        addEventListener() {},
        setAttribute: (k: string, v: string) => (own[k] = v),
      };
    },
    createTextNode: (text: string) => text,
  });
  for (const label of ['PR #51 を見る', 'PR #51 を見る', 'PR #52 を見る'])
    reviewEntryButton('me/app#1', label, () => {});
  reviewEntryButton('me/app#2', 'PR #51 を見る', () => {});
  vi.unstubAllGlobals();
  const keys = attrs.map((a) => a['data-key']);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect(new Set(keys).size).toBe(3);
});
