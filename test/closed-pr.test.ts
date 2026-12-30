import { describe, expect, it } from 'vitest';
import { closedPrOf, isChoiceText, tidyCheck } from '../src/renderer/closed-pr';
import type { ConsultDetail } from '../src/renderer/consultation-send';
import { pullRequestOf } from '../src/renderer/consultation-send';
import type { PullRequest, TicketComment } from '../src/shared/types';

const pr = (n: number, state: PullRequest['state']): PullRequest => ({
  repo: 'me/app',
  number: n,
  title: `p${n}`,
  url: `https://github.com/me/app/pull/${n}`,
  state,
  body: '',
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  checks: 'none',
  updatedAt: '2026-12-01T00:00:00Z',
});

/** 着地の確認は、見てほしいものに PR の files 画面の URL を持つ */
const detail = (
  pullRequests: PullRequest[],
  lookAt = [{ title: 't', url: 'https://github.com/me/app/pull/14/files' }],
): Pick<ConsultDetail, 'parsed' | 'pullRequests'> => ({
  parsed: { lookAt } as ConsultDetail['parsed'],
  pullRequests,
});

describe('closedPrOf（閉じた PR のマージ確認か）', () => {
  it('確認が指す PR が閉じていて、開いている PR が無ければ、その PR', () => {
    expect(closedPrOf('merge', detail([pr(14, 'closed')]))?.number).toBe(14);
    expect(closedPrOf('merge_head', detail([pr(14, 'closed')]))?.number).toBe(
      14,
    );
  });
  it('開いている PR は、マージのまま', () => {
    expect(closedPrOf('merge', detail([pr(14, 'open')]))).toBeUndefined();
    expect(closedPrOf('merge', detail([pr(14, 'draft')]))).toBeUndefined();
  });
  it('閉じた PR のほかに、作り直した開いた PR があれば、マージのまま', () => {
    expect(
      closedPrOf('merge', detail([pr(14, 'closed'), pr(15, 'open')])),
    ).toBeUndefined();
    expect(
      closedPrOf('merge', detail([pr(14, 'closed'), pr(15, 'draft')])),
    ).toBeUndefined();
  });
  it('マージ済みは、今のまま', () => {
    expect(closedPrOf('merge', detail([pr(14, 'merged')]))).toBeUndefined();
  });
  it('詳細がまだ無い、または PR が読めていないときは、今のまま', () => {
    expect(closedPrOf('merge', undefined)).toBeUndefined();
    expect(closedPrOf('merge', detail([]))).toBeUndefined();
  });
  it('確認が指す PR の URL に合わなければ、今のまま（開いている PR が 1 つだけ、の代わりは使わない）', () => {
    expect(closedPrOf('merge', detail([pr(13, 'closed')]))).toBeUndefined();
    expect(closedPrOf('merge', detail([pr(14, 'closed')], []))).toBeUndefined();
  });
  it('マージの確認でない相談は、今のまま', () => {
    for (const r of [
      'merge_blocked',
      'agent',
      'open_pr',
      'pr_closed',
      undefined,
    ])
      expect(closedPrOf(r, detail([pr(14, 'closed')]))).toBeUndefined();
  });
  it('/files や /commits のついた URL も、同じ PR を指す', () => {
    const d = detail(
      [pr(14, 'closed')],
      [{ title: 't', url: 'https://github.com/me/app/pull/14/commits' }],
    );
    expect(closedPrOf('merge_head', d)?.number).toBe(14);
  });
});

describe('pullRequestOf: files の URL でも、確認が指す PR を返す', () => {
  it('閉じた PR だけでも、指している PR を返す', () => {
    expect(
      pullRequestOf(detail([pr(14, 'closed')]) as ConsultDetail)?.number,
    ).toBe(14);
  });
});

const comment = (
  id: number,
  reason: string,
  lookUrl: string,
): TicketComment => ({
  id,
  author: 'twin',
  body: [
    '**x**',
    '#### 質問',
    'q',
    '#### 選択肢',
    '1. マージする',
    '   - 選ぶと: 何かする',
    '#### 見てほしいもの',
    `- [t](${lookUrl})`,
  ].join('\n'),
  url: '',
  createdAt: '2026-12-01T00:00:00Z',
  byTwin: true,
  marker: { kind: 'escalation', attrs: { reason } },
  thumbsUp: 0,
  thumbsDown: 0,
});

describe('tidyCheck（片付ける直前に読み直した結果の確かめ）', () => {
  const fresh = (prs: PullRequest[], state: 'open' | 'closed' = 'open') => ({
    ticket: { state },
    comments: [comment(5, 'merge', 'https://github.com/me/app/pull/14/files')],
    pullRequests: prs,
  });
  it('閉じた PR のままなら片付けてよい', () => {
    expect(tidyCheck(fresh([pr(14, 'closed')])).ok).toBe(true);
  });
  it('再オープンされていたら、片付けず理由を返す', () => {
    const r = tidyCheck(fresh([pr(14, 'open')]));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toContain('閉じた PR ではなくなって');
  });
  it('PR を読めない（空）、マージ済みも、片付けない', () => {
    expect(tidyCheck(fresh([])).ok).toBe(false);
    expect(tidyCheck(fresh([pr(14, 'merged')])).ok).toBe(false);
  });
  it('Issue がもう閉じていれば、片付けない', () => {
    expect(tidyCheck(fresh([pr(14, 'closed')], 'closed')).ok).toBe(false);
  });
  it('相談が無ければ、片付けない', () => {
    expect(
      tidyCheck({
        ticket: { state: 'open' },
        comments: [],
        pullRequests: [pr(14, 'closed')],
      }).ok,
    ).toBe(false);
  });
  it('相談の種類がマージの確認でなくなっていれば、片付けない', () => {
    expect(
      tidyCheck({
        ticket: { state: 'open' },
        comments: [
          comment(
            6,
            'merge_blocked',
            'https://github.com/me/app/pull/14/files',
          ),
        ],
        pullRequests: [pr(14, 'closed')],
      }).ok,
    ).toBe(false);
  });
});

describe('isChoiceText（選択肢を選ぶだけの文か）', () => {
  const opts = ['マージする', 'マージしないで終える'];
  it('番号だけ、または選択肢の文そのもの', () => {
    for (const t of [
      '1',
      ' 2 ',
      '１',
      '1.',
      '1) マージする',
      'マージする',
      'マージしないで終える。',
    ])
      expect(isChoiceText(t, opts)).toBe(true);
  });
  it('それ以外の文は、質問', () => {
    for (const t of [
      'なぜ閉じたの？',
      'マージするのはいつ？',
      '1 はなぜ？',
      '',
    ])
      expect(isChoiceText(t, opts)).toBe(false);
  });
});

describe('pullRequestOf: 指している PR が閉じ、同じブランチの PR が開いているとき', () => {
  it('開いている方を返す（core が着地で見るのも開いている PR）', () => {
    expect(
      pullRequestOf(detail([pr(14, 'closed'), pr(15, 'open')]) as ConsultDetail)
        ?.number,
    ).toBe(15);
  });
  it('指している PR が開いていれば、それを優先する', () => {
    expect(
      pullRequestOf(detail([pr(15, 'open'), pr(14, 'open')]) as ConsultDetail)
        ?.number,
    ).toBe(14);
  });
});
