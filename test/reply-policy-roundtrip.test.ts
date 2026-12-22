import { describe, expect, it } from 'vitest';
import {
  blockedEscalation,
  disagreementEscalation,
  investigationWidenEscalation,
  maxTurnsEscalation,
  noRouteEscalation,
  requestCapEscalation,
  reviewerEscalation,
  reviewGapEscalation,
  specApprovalEscalation,
  uncertainEscalation,
  wontdoEscalation,
} from '../src/core/escalation-fallbacks';
import type { BlockedOperation } from '../src/core/guard';
import {
  askInApp,
  blockedConsult,
  mergeConsult,
  mergeHeadConsult,
  type LandingResult,
} from '../src/core/landing';
import {
  escalationComment,
  type Escalation,
  type StageOutput,
} from '../src/core/prompts';
import {
  PR_CLOSED_REASON,
  PR_FAILED_REASON,
  prClosedEscalation,
  prFailedEscalation,
} from '../src/core/pull-request';
import {
  dirtyEscalation,
  mismatchEscalation,
} from '../src/core/workspace-checks';
import { parseEscalation } from '../src/shared/escalation';
import {
  GATED_LABELS,
  REPLY_POLICY,
  textChoosable,
} from '../src/shared/reply-policy';

/**
 * プログラムが書く確認は、すべて「builder → escalationComment（GitHub に書く文）→ parseEscalation（アプリが読み戻す）」を通した文面で
 * 表（REPLY_POLICY）と突き合わせる。builder が選択肢の文面や reason を足したのに、表を決め忘れると、ここで落ちる。
 * 画面が読み戻す文面（「（推奨）」などの印を外したもの）と、表の文面が食い違っても落ちる
 */

interface Written {
  reason: string;
  escalation: Escalation;
}

const out = (o: Partial<StageOutput> = {}): StageOutput => ({
  summary_markdown: 'README に 1 行足した',
  outcome: 'advance',
  ...o,
});
const decision = {
  chosen: 'A 案',
  rationale: '早い',
  alternatives: [{ option: 'B 案', why_not: '遅い' }],
  confidence: 0.3,
};

const KINDS = [
  'open_pr',
  'merge_to_base',
  'deploy',
  'payment',
  'data_deletion',
  'external_send',
] as const;
const op = (
  kind: (typeof KINDS)[number],
  extra: Partial<BlockedOperation> = {},
): BlockedOperation => ({
  kind,
  reason: 'x',
  command: 'Bash curl -s https://example.com',
  ...extra,
});
const report = {
  ref: 1,
  purpose: '確かめたかった',
  instead: '別の方法で確かめた',
  needed: true,
  without: '見逃す',
};

const landing = (r: LandingResult): Written => {
  if (r.kind !== 'consult') throw new Error('確認のはず');
  return { reason: r.reason, escalation: r.escalation };
};
const pr = { number: 7 };

const blocked: Written[] = KINDS.flatMap((kind) =>
  [false, true].flatMap((permit) =>
    [
      blockedEscalation('review', [{ op: op(kind) }], out(), permit),
      blockedEscalation(
        'review',
        [{ op: op(kind) }],
        out({ outcome: 'back' }),
        permit,
      ),
      blockedEscalation(
        'review',
        [{ op: op(kind), report: { ...report, recommend: 'without' } }],
        out(),
        permit,
      ),
      blockedEscalation(
        'review',
        [{ op: op(kind, { requested: true }) }],
        out(),
        permit,
      ),
      blockedEscalation('review', [{ op: op(kind) }], out(), permit, {
        grantableAlone: [1],
        refused: [
          { ref: 2, purpose: 'p', without: 'w', reason: 'r', label: 'l' },
        ],
        written: uncertainEscalation('review', out({ decision })),
      }),
    ].map((escalation) => ({ reason: kind, escalation })),
  ),
);

const written: Written[] = [
  ...blocked,
  { reason: 'request_cap', escalation: requestCapEscalation('review', 2) },
  { reason: 'max_turns', escalation: maxTurnsEscalation('review', 60) },
  {
    reason: 'disagreement',
    escalation: disagreementEscalation('review', 3, '指摘'),
  },
  { reason: 'reviewer', escalation: reviewerEscalation('review', '指摘') },
  { reason: 'spec_approval', escalation: specApprovalEscalation('指摘') },
  ...(['bug', 'feature', undefined] as const).map((kind) => ({
    reason: 'review_gap',
    escalation: reviewGapEscalation(kind),
  })),
  {
    reason: 'investigation_widen',
    escalation: investigationWidenEscalation('implementation'),
  },
  {
    reason: 'no_route',
    escalation: noRouteEscalation('review', 'implementation'),
  },
  { reason: 'review_blocked', escalation: dirtyEscalation(['a.txt']) },
  { reason: 'review_blocked', escalation: mismatchEscalation('h', 'b') },
  {
    reason: PR_FAILED_REASON,
    escalation: prFailedEscalation('HTTP 500', 'b', 'main'),
  },
  {
    reason: PR_CLOSED_REASON,
    escalation: prClosedEscalation({ number: 3, url: 'u' }),
  },
  // 着地（core/landing.ts）
  landing(blockedConsult('me/app', pr, '見出し', '背景')),
  landing(askInApp('me/app', 'abc1234')),
  landing(
    mergeHeadConsult({
      repo: 'me/app',
      pr,
      head: 'b'.repeat(40),
      approved: 'a'.repeat(40),
      unrecorded: false,
    }),
  ),
  landing(
    mergeHeadConsult({
      repo: 'me/app',
      pr,
      head: 'b'.repeat(40),
      approved: undefined,
      unrecorded: true,
    }),
  ),
  landing(
    mergeHeadConsult({
      repo: 'me/app',
      pr,
      head: 'b'.repeat(40),
      approved: undefined,
      unrecorded: false,
    }),
  ),
  ...[true, false].map((sure) =>
    landing(
      mergeConsult({
        repo: 'me/app',
        pr,
        approved: 'a'.repeat(40),
        review: { reason: 'r', lookAt: [] },
        reviewerNeeds: !sure,
        floorReasons: [],
        soft: [],
        sure,
        verify: 'pnpm test',
      }),
    ),
  ),
];

const labelsOf = (w: Written): string[] =>
  parseEscalation(escalationComment('e1', w.reason, w.escalation)).options.map(
    (o) => o.text,
  );

const agentWritten: Written[] = [
  {
    reason: 'low_confidence',
    escalation: uncertainEscalation('review', out({ decision })),
  },
  { reason: 'agent', escalation: uncertainEscalation('review', out()) },
  { reason: 'wontdo', escalation: wontdoEscalation('review', out()) },
];

describe('プログラムが書く確認の選択肢は、書いて読み戻した文面で、表と一致する', () => {
  it('どの選択肢の文面にも、プログラムが足した印（（推奨）など）は残らない', () => {
    for (const w of [...written, ...agentWritten])
      for (const label of labelsOf(w))
        expect(label, `${w.reason}: ${label}`).not.toMatch(
          /（推奨）|（分身のおすすめ）/,
        );
  });

  it.each(written.map((w, i) => [w.reason, i] as const))(
    '%s（#%d）の選択肢は、すべて表にあり、言葉で選べるかが表のとおり',
    (_reason, i) => {
      const w = written[i] as Written;
      const rule = REPLY_POLICY[w.reason as keyof typeof REPLY_POLICY];
      expect(rule, `${w.reason} が表に無い`).toBeDefined();
      if (rule.options !== 'fixed') throw new Error('固定の文面のはず');
      for (const label of labelsOf(w)) {
        const inText = rule.text.includes(label);
        const inButton = rule.button.includes(label);
        expect(inText || inButton, `${w.reason}: 「${label}」が表に無い`).toBe(
          true,
        );
        expect(textChoosable(w.reason, label), `${w.reason}: ${label}`).toBe(
          inText && !GATED_LABELS.includes(label),
        );
      }
    },
  );

  it('表にある文面（言葉で選べる、ボタンだけ）は、どれも、その reason で実際に書かれる（表に、もう書かれない文面を残さない）', () => {
    for (const [reason, rule] of Object.entries(REPLY_POLICY)) {
      if (rule.options !== 'fixed') continue;
      const seen = new Set(
        written.filter((w) => w.reason === reason).flatMap(labelsOf),
      );
      expect(
        seen.size,
        `${reason} を書く builder が、このテストに無い`,
      ).toBeGreaterThan(0);
      for (const label of [...rule.text, ...rule.button])
        expect(seen, `${reason}: 「${label}」を書く builder が無い`).toContain(
          label,
        );
    }
  });

  it('分身が文面を書く reason（agent、low_confidence、wontdo）は、どの選択肢も言葉で選べ、実行を伴う文面は含まない', () => {
    for (const w of agentWritten)
      for (const label of labelsOf(w)) {
        expect(GATED_LABELS).not.toContain(label);
        expect(textChoosable(w.reason, label), `${w.reason}: ${label}`).toBe(
          true,
        );
      }
  });

  it('表の reason は、このテストが書く reason と同じ（足し忘れを見つける）', () => {
    const covered = new Set([...written, ...agentWritten].map((w) => w.reason));
    expect([...covered].sort()).toEqual(Object.keys(REPLY_POLICY).sort());
  });
});
