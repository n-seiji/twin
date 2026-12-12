import { describe, expect, it } from 'vitest';
import type {
  AnswerRecord,
  ApprovalRecord,
  ConsultationRecord,
} from '../src/core/landing';
import {
  approvedMergeCarryover,
  CARRYOVER_MAX_AGE_MS,
  type CarryoverInput,
  type ConflictRecord,
} from '../src/core/merge-carryover';
import type { TicketComment } from '../src/shared/types';

const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const H3 = '3'.repeat(40);
const B1 = 'b'.repeat(40);
const B2 = 'c'.repeat(40);

const comment = (
  id: number,
  o: Partial<TicketComment> & { kind?: string; attrs?: Record<string, string> },
): TicketComment => {
  const { kind, attrs, ...rest } = o;
  return {
    id,
    author: 'me',
    body: '',
    url: `u#${id}`,
    createdAt: new Date(Date.UTC(2026, 11, 1, 0, 0, id)).toISOString(),
    byTwin: kind !== undefined,
    marker: kind ? { kind, attrs: attrs ?? {} } : undefined,
    thumbsUp: 0,
    thumbsDown: 0,
    ...rest,
  };
};

/** 本人が H1 の「マージする」と答え → コンフリクトを見つけて直しに戻り → H2 を AI レビュアーが承認した、ところ */
function base(): CarryoverInput {
  const consultations: ConsultationRecord[] = [
    { ticket: 'me/app#1', commentId: 10, reason: 'merge', head: H1 },
  ];
  const answers: AnswerRecord[] = [
    { ticket: 'me/app#1', commentId: 11, consultationCommentId: 10 },
  ];
  const conflicts: ConflictRecord[] = [
    {
      ticket: 'me/app#1',
      pr: 7,
      commentId: 12,
      base: B1,
      head: H1,
      at: '2026-12-01T00:00:12.000Z',
      approvedBy: { consultation: 10, answer: 11 },
    },
  ];
  const approvals: ApprovalRecord[] = [
    {
      ticket: 'me/app#1',
      commentId: 14,
      gate: 'review',
      verdict: 'approve',
      head: H2,
      human_review: 'not_needed',
      pr: 7,
    },
  ];
  return {
    autonomy: 'supervised',
    ticket: 'me/app#1',
    pr: 7,
    owner: 'me',
    head: H2,
    comments: [
      comment(10, { kind: 'escalation', attrs: { reason: 'merge', head: H1 } }),
      comment(11, { body: '1. マージする' }),
      comment(12, { kind: 'conflict', attrs: { pr: '7', base: B1 } }),
      comment(13, { kind: 'stage', attrs: { stage: 'implementation' } }),
      comment(14, {
        kind: 'review',
        attrs: { gate: 'review', verdict: 'approve', head: H2 },
      }),
    ],
    consultations,
    answers,
    conflicts,
    approvals,
    unpushed: [],
    stops: [],
    // 最初のコンフリクトの記録（00:00:12）の 1 時間後
    now: Date.parse('2026-12-01T01:00:12.000Z'),
    maxAttempts: 3,
  };
}

const without = <T>(xs: T[], at: number) => xs.filter((_, i) => i !== at);

describe('approvedMergeCarryover: 本人が「マージする」と答えたあと、分身がコンフリクトを直しただけのとき', () => {
  it('証拠が揃っていれば、適用する（どの確認と返答に基づくかを返す）', () => {
    expect(approvedMergeCarryover(base())).toEqual({
      applies: true,
      consultation: 10,
      answer: 11,
      attempts: 1,
      // 先頭の祖先の確認に使う（本人が見た先頭と、直したときのベース）
      approvedHead: H1,
      bases: [B1],
    });
  });

  it('assist は使わない。dark は元からマージの基準で決めるので、ここでは使わない', () => {
    for (const autonomy of ['assist', 'dark'] as const)
      expect(approvedMergeCarryover({ ...base(), autonomy })).toMatchObject({
        applies: false,
      });
  });

  it('「マージする」と答える前に見つけたコンフリクト（approvedBy が無い）は使わない', () => {
    const i = base();
    expect(
      approvedMergeCarryover({
        ...i,
        conflicts: i.conflicts.map((r) => ({ ...r, approvedBy: undefined })),
      }),
    ).toMatchObject({ applies: false });
  });

  it('アプリの答えの記録が無い（GitHub に直接書いた）なら使わない', () => {
    expect(approvedMergeCarryover({ ...base(), answers: [] })).toMatchObject({
      applies: false,
    });
  });

  it('答えの記録が別の確認への返答なら使わない', () => {
    const i = base();
    expect(
      approvedMergeCarryover({
        ...i,
        answers: [
          { ticket: 'me/app#1', commentId: 11, consultationCommentId: 9 },
        ],
      }),
    ).toMatchObject({ applies: false });
  });

  it('別のチケットの記録は使わない', () => {
    const i = base();
    expect(
      approvedMergeCarryover({
        ...i,
        conflicts: i.conflicts.map((r) => ({ ...r, ticket: 'me/app#2' })),
      }),
    ).toMatchObject({ applies: false });
  });

  it('同じ TWIN_HOME の共有ファイルにある別のチケットの記録は、どの種類でも持ち越しの証拠にならない', () => {
    const i = base();
    const other = <T extends { ticket: string }>(xs: T[]): T[] =>
      xs.map((r) => ({ ...r, ticket: 'me/app#2' }));
    // 1 種類でも、自分のチケットの記録が無く、同じ中身が別のチケットの名前で並んでいるだけなら使わない
    for (const k of [
      'conflicts',
      'consultations',
      'answers',
      'approvals',
    ] as const)
      expect(approvedMergeCarryover({ ...i, [k]: other(i[k]) })).toMatchObject({
        applies: false,
      });
    // 自分の記録に、別のチケットの記録が混ざっているだけなら、使える
    expect(
      approvedMergeCarryover({
        ...i,
        conflicts: [...other(i.conflicts), ...i.conflicts],
        consultations: [...other(i.consultations), ...i.consultations],
        answers: [...other(i.answers), ...i.answers],
        approvals: [...other(i.approvals), ...i.approvals],
        unpushed: [{ ticket: 'me/app#2', at: '2026-12-01T00:00:13.000Z' }],
      }),
    ).toMatchObject({ applies: true });
  });

  it('別の PR のコンフリクトの記録は使わない', () => {
    const i = base();
    expect(approvedMergeCarryover({ ...i, pr: 8 })).toMatchObject({
      applies: false,
    });
  });

  it('コンフリクトを見つけたときの先頭が、確認が見せた先頭と違えば使わない', () => {
    const i = base();
    expect(
      approvedMergeCarryover({
        ...i,
        conflicts: i.conflicts.map((r) => ({ ...r, head: H3 })),
      }),
    ).toMatchObject({ applies: false });
  });

  it('返答が「マージする」でなければ使わない（直してほしい点、補足つき）', () => {
    for (const body of [
      '2. 直してほしい点を書く',
      '1. マージする\nでも README だけ',
    ]) {
      const i = base();
      expect(
        approvedMergeCarryover({
          ...i,
          comments: i.comments.map((c) => (c.id === 11 ? { ...c, body } : c)),
        }),
      ).toMatchObject({ applies: false });
    }
  });

  it('確認が分身の記録に無い、または印と食い違うなら使わない', () => {
    const i = base();
    expect(approvedMergeCarryover({ ...i, consultations: [] })).toMatchObject({
      applies: false,
    });
    expect(
      approvedMergeCarryover({
        ...i,
        consultations: [{ ...i.consultations[0]!, head: H3 }],
      }),
    ).toMatchObject({ applies: false });
  });

  it('答えのあとに本人がほかのことを書いたら、そこで終わる', () => {
    const i = base();
    expect(
      approvedMergeCarryover({
        ...i,
        comments: [
          ...i.comments,
          comment(15, { body: 'やっぱり README も直して' }),
        ],
      }),
    ).toMatchObject({ applies: false });
  });

  it('答えのあとに新しい確認が出ていたら、答えられたかにかかわらず終わる', () => {
    const i = base();
    expect(
      approvedMergeCarryover({
        ...i,
        comments: [
          ...i.comments,
          comment(15, {
            kind: 'escalation',
            attrs: { reason: 'merge', head: H2 },
          }),
        ],
      }),
    ).toMatchObject({ applies: false });
  });

  it('分身の印のコメントが無い、または答えより前、または別の PR・別のベースなら使わない', () => {
    const i = base();
    const swap = (f: (c: TicketComment) => TicketComment) =>
      approvedMergeCarryover({
        ...i,
        comments: i.comments.map((c) => (c.id === 12 ? f(c) : c)),
      });
    expect(
      swap((c) => ({ ...c, byTwin: false, marker: undefined })),
    ).toMatchObject({ applies: false });
    expect(
      swap((c) => ({
        ...c,
        marker: { kind: 'conflict', attrs: { pr: '8', base: B1 } },
      })),
    ).toMatchObject({ applies: false });
    expect(
      swap((c) => ({
        ...c,
        marker: { kind: 'conflict', attrs: { pr: '7', base: B2 } },
      })),
    ).toMatchObject({ applies: false });
    // 答えより前に書かれた印
    expect(
      approvedMergeCarryover({
        ...i,
        comments: [
          comment(9, { kind: 'conflict', attrs: { pr: '7', base: B1 } }),
          ...i.comments.filter((c) => c.id !== 12),
        ],
        conflicts: i.conflicts.map((r) => ({ ...r, commentId: 9 })),
      }),
    ).toMatchObject({ applies: false });
  });

  it('今の先頭を、直したあとのレビューの承認の記録（この PR に結びつき、コンフリクトの印より後）が支えていなければ使わない', () => {
    const i = base();
    // 承認の記録が無い先頭（承認のあとに、ほかの人のコミットが増えた）
    expect(approvedMergeCarryover({ ...i, head: H3 })).toMatchObject({
      applies: false,
    });
    expect(approvedMergeCarryover({ ...i, approvals: [] })).toMatchObject({
      applies: false,
    });
    // PR に結びついていない記録
    expect(
      approvedMergeCarryover({
        ...i,
        approvals: i.approvals.map((r) => ({ ...r, pr: undefined })),
      }),
    ).toMatchObject({ applies: false });
    // 別の PR の記録
    expect(
      approvedMergeCarryover({
        ...i,
        approvals: i.approvals.map((r) => ({ ...r, pr: 8 })),
      }),
    ).toMatchObject({ applies: false });
    // コンフリクトの印より前に承認された先頭
    expect(
      approvedMergeCarryover({
        ...i,
        approvals: i.approvals.map((r) => ({ ...r, commentId: 5 })),
      }),
    ).toMatchObject({ applies: false });
    // 直していない（先頭が確認が見せたままで、承認だけ撮り直した）
    expect(
      approvedMergeCarryover({
        ...i,
        head: H1,
        approvals: i.approvals.map((r) => ({ ...r, head: H1 })),
      }),
    ).toMatchObject({ applies: false });
    // 承認ではない記録
    expect(
      approvedMergeCarryover({
        ...i,
        approvals: i.approvals.map((r) => ({ ...r, verdict: 'revise' })),
      }),
    ).toMatchObject({ applies: false });
  });

  it('直すために実装へ戻ったあとで、作業用のコピーと PR がずれて push し直した（unpushed）なら使わない', () => {
    const i = base();
    expect(
      approvedMergeCarryover({
        ...i,
        unpushed: [{ ticket: 'me/app#1', at: '2026-12-01T00:00:13.000Z' }],
      }),
    ).toMatchObject({ applies: false });
    // コンフリクトを見つける前のずれは関係ない
    expect(
      approvedMergeCarryover({
        ...i,
        unpushed: [{ ticket: 'me/app#1', at: '2026-12-01T00:00:01.000Z' }],
      }),
    ).toMatchObject({ applies: true });
  });

  it('同じ答えのもとで 2 回目のコンフリクトを直したときも使える。上限（maxAttempts）を超えたら使わない', () => {
    const i = base();
    const second: ConflictRecord = {
      ticket: 'me/app#1',
      pr: 7,
      commentId: 15,
      base: B2,
      head: H2,
      at: '2026-12-01T00:00:15.000Z',
      approvedBy: { consultation: 10, answer: 11 },
    };
    const two: CarryoverInput = {
      ...i,
      head: H3,
      comments: [
        ...i.comments,
        comment(15, { kind: 'conflict', attrs: { pr: '7', base: B2 } }),
        comment(17, {
          kind: 'review',
          attrs: { gate: 'review', verdict: 'approve', head: H3 },
        }),
      ],
      conflicts: [...i.conflicts, second],
      approvals: [
        ...i.approvals,
        { ...i.approvals[0]!, commentId: 17, head: H3 },
      ],
    };
    expect(approvedMergeCarryover(two)).toMatchObject({
      applies: true,
      attempts: 2,
    });
    expect(approvedMergeCarryover({ ...two, maxAttempts: 1 })).toMatchObject({
      applies: false,
    });
    // 2 回目の先頭（H2）を、直したあとのレビューが承認した記録が無ければ、鎖が切れている
    expect(
      approvedMergeCarryover({ ...two, approvals: without(two.approvals, 0) }),
    ).toMatchObject({ applies: false });
  });

  it('最初のコンフリクトの記録から 72 時間を過ぎたら使わない（その手前までは使える）', () => {
    const i = base();
    const first = Date.parse('2026-12-01T00:00:12.000Z');
    expect(CARRYOVER_MAX_AGE_MS).toBe(72 * 60 * 60 * 1000);
    expect(
      approvedMergeCarryover({ ...i, now: first + CARRYOVER_MAX_AGE_MS }),
    ).toMatchObject({ applies: true });
    expect(
      approvedMergeCarryover({ ...i, now: first + CARRYOVER_MAX_AGE_MS + 1 }),
    ).toMatchObject({ applies: false });
  });

  it('答えたあとに本人が実行を止めていたら（stopped）、あとで続けても使わない', () => {
    const i = base();
    // 答えた確認の id を持つ停止
    expect(
      approvedMergeCarryover({
        ...i,
        stops: [{ at: '2026-12-01T00:00:20.000Z', consultationCommentId: 10 }],
      }),
    ).toMatchObject({ applies: false });
    // 確認の id が無くても、答えのコメントより後の停止なら使わない
    expect(
      approvedMergeCarryover({
        ...i,
        stops: [{ at: '2026-12-01T00:00:30.000Z' }],
      }),
    ).toMatchObject({ applies: false });
    // 答えより前の停止は関係ない
    expect(
      approvedMergeCarryover({
        ...i,
        stops: [{ at: '2026-12-01T00:00:05.000Z' }],
      }),
    ).toMatchObject({ applies: true });
  });

  it('同じ答えの鎖の途中に、approvedBy の無い（または別の答えの）コンフリクトの記録があれば使わない', () => {
    const i = base();
    const second: ConflictRecord = {
      ticket: 'me/app#1',
      pr: 7,
      commentId: 15,
      base: B2,
      head: H2,
      at: '2026-12-01T00:00:15.000Z',
      approvedBy: { consultation: 10, answer: 11 },
    };
    const third: ConflictRecord = {
      ...second,
      commentId: 17,
      head: H3,
      at: '2026-12-01T00:00:17.000Z',
    };
    const chain: CarryoverInput = {
      ...i,
      head: '4'.repeat(40),
      comments: [
        ...i.comments,
        comment(15, { kind: 'conflict', attrs: { pr: '7', base: B2 } }),
        comment(16, {
          kind: 'review',
          attrs: { gate: 'review', verdict: 'approve', head: H3 },
        }),
        comment(17, { kind: 'conflict', attrs: { pr: '7', base: B2 } }),
        comment(18, {
          kind: 'review',
          attrs: { gate: 'review', verdict: 'approve', head: '4'.repeat(40) },
        }),
      ],
      conflicts: [...i.conflicts, second, third],
      approvals: [
        ...i.approvals,
        { ...i.approvals[0]!, commentId: 16, head: H3 },
        { ...i.approvals[0]!, commentId: 18, head: '4'.repeat(40) },
      ],
    };
    // 鎖が切れていなければ使える（この組み立ての確認）
    expect(approvedMergeCarryover(chain)).toMatchObject({ applies: true });
    const gap = (r: ConflictRecord): ConflictRecord => ({
      ...r,
      approvedBy: undefined,
    });
    expect(
      approvedMergeCarryover({
        ...chain,
        conflicts: [chain.conflicts[0]!, gap(second), third],
      }),
    ).toMatchObject({ applies: false });
    expect(
      approvedMergeCarryover({
        ...chain,
        conflicts: [
          chain.conflicts[0]!,
          { ...second, approvedBy: { consultation: 10, answer: 99 } },
          third,
        ],
      }),
    ).toMatchObject({ applies: false });
  });
});
