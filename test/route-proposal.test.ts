import { describe, expect, it } from 'vitest';
import { DEFAULT_ROUTES, ROUTE_RULES, validateRoute } from '../src/core/domain';
import {
  reportOnlyNoImplementation,
  NEEDS_A_STAGE,
  validateProposal,
} from '../src/core/route-proposal';

const repos = ['me/app'];
const current = new Map([['me/app', DEFAULT_ROUTES]]);
const check = (over: Record<string, unknown> = {}) =>
  validateProposal(
    {
      repo: 'me/app',
      kind: 'bug',
      stages: ['investigation'].length
        ? ['problem', 'solutions', 'implementation', 'review', 'report', 'done']
        : [],
      ...over,
    } as never,
    repos,
    current,
  );

describe('validateProposal', () => {
  it('決まりを守り、いまと違う提案は通り、いまの手順を before に持つ', () => {
    expect(check()).toEqual({
      ok: true,
      repo: 'me/app',
      kind: 'bug',
      before: DEFAULT_ROUTES.bug,
      after: [
        'problem',
        'solutions',
        'implementation',
        'review',
        'report',
        'done',
      ],
    });
  });

  it('done を省いても、parseWorkflow の routes と同じく補う', () => {
    const r = check({ stages: ['problem', 'report'] });
    expect(r).toMatchObject({ ok: true, after: ['problem', 'report', 'done'] });
  });

  it('設定に無い repo は断る', () => {
    expect(check({ repo: 'evil/app' })).toEqual({
      ok: false,
      reason: 'evil/app は設定の repos にありません',
    });
  });

  it('手順を読めていない repo は断る', () => {
    expect(
      validateProposal(
        { repo: 'me/app', kind: 'bug', stages: ['problem', 'done'] },
        repos,
        new Map(),
      ),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining('読めていない'),
    });
  });

  it('知らない種類は断る', () => {
    expect(check({ kind: 'chore' })).toEqual({
      ok: false,
      reason: '知らない種類です: chore',
    });
  });

  it('知らないステージは断る（新しいステージは作れない）', () => {
    expect(check({ stages: ['problem', 'deploy', 'done'] })).toEqual({
      ok: false,
      reason: '未知のステージ: deploy',
    });
  });

  it('標準の順序に反するものは断る（重複も）', () => {
    expect(check({ stages: ['report', 'problem', 'done'] })).toEqual({
      ok: false,
      reason: ROUTE_RULES.order,
    });
    expect(check({ stages: ['problem', 'problem', 'done'] })).toEqual({
      ok: false,
      reason: ROUTE_RULES.order,
    });
  });

  it('implementation を含むのに review が無いものは断る（記載の修正の review は省けない）', () => {
    expect(
      check({ kind: 'docs', stages: ['implementation', 'report', 'done'] }),
    ).toEqual({
      ok: false,
      reason: ROUTE_RULES.implementationNeedsReview,
    });
  });

  it('implementation ごと外すなら review も外せる', () => {
    expect(check({ kind: 'docs', stages: ['report'] })).toMatchObject({
      ok: true,
      after: ['report', 'done'],
    });
  });

  it('いまの手順と同じ提案は断る', () => {
    expect(check({ stages: [...DEFAULT_ROUTES.bug] })).toEqual({
      ok: false,
      reason: 'いまの手順と同じなので、変える必要がありません',
    });
  });

  it('調査には実装を入れられない。理由を平易に言う（調査は変更を届けない決まりで動くため）', () => {
    const r = validateProposal(
      {
        repo: 'me/app',
        kind: 'investigation',
        stages: ['problem', 'implementation', 'review', 'report'],
      },
      repos,
      current,
    );
    expect(r).toEqual({
      ok: false,
      reason: reportOnlyNoImplementation('調査'),
    });
    expect(reportOnlyNoImplementation('調査')).toContain(
      'コミット、push、PR を出さない',
    );
  });

  it('調査でも、実装を入れない変更は通る。ほかの種類は、実装を入れられる', () => {
    expect(
      validateProposal(
        { repo: 'me/app', kind: 'investigation', stages: ['report'] },
        repos,
        current,
      ),
    ).toMatchObject({ ok: true, after: ['report', 'done'] });
    expect(
      check({
        kind: 'docs',
        stages: ['problem', 'implementation', 'review', 'done'],
      }),
    ).toMatchObject({ ok: true });
  });

  it('done のほかにステージが無い手順は断る（チャットからの提案だけ。WORKFLOW.md の読み込みは変えない）', () => {
    for (const stages of [['done'], []])
      expect(check({ stages })).toEqual({ ok: false, reason: NEEDS_A_STAGE });
    // validateRoute 自体は、done だけを通す（WORKFLOW.md の routes を読むときの今の動き）
    expect(() => validateRoute(['done'])).not.toThrow();
  });
});
