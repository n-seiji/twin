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
  uncertainEscalation,
  wontdoEscalation,
} from '../src/core/escalation-fallbacks';
import { parseLandingReply } from '../src/core/landing';
import type { StageOutput } from '../src/core/prompts';
import {
  PR_CLOSED_REASON,
  PR_FAILED_REASON,
  prClosedEscalation,
  prFailedEscalation,
} from '../src/core/pull-request';
import { dirtyEscalation } from '../src/core/workspace-checks';
import { REASON_POLICY } from '../src/shared/ask-group';
import { PERMIT_OPTION_TEXT } from '../src/shared/permit';
import {
  GATED_LABELS,
  PR_REOPENED_LABEL,
  PR_RETRY_LABEL,
  REPLY_POLICY,
  MERGE_LABEL,
  textChoosable,
} from '../src/shared/reply-policy';
import { DEFAULT_WORKFLOW } from '../src/core/workflow';

describe('REPLY_POLICY（言葉で選んでよい選択肢）', () => {
  it('REASON_POLICY にある reason は、すべて決めてある（新しい reason を足したらここで落ちる）', () => {
    expect(Object.keys(REPLY_POLICY).sort()).toEqual(
      Object.keys(REASON_POLICY).sort(),
    );
  });

  it('言葉で選べる文面に、実行を伴う選択肢は 1 つも入っていない', () => {
    for (const [reason, rule] of Object.entries(REPLY_POLICY)) {
      if (rule.options === 'agent') continue;
      for (const label of rule.text)
        expect(GATED_LABELS, `${reason}: ${label}`).not.toContain(label);
    }
  });

  it('実行を伴う選択肢の文面は、core が実際に使っている文面と同じ', () => {
    expect(GATED_LABELS).toContain(PERMIT_OPTION_TEXT);
    expect(GATED_LABELS).toContain(PR_RETRY_LABEL);
    expect(GATED_LABELS).toContain(PR_REOPENED_LABEL);
    // 着地は、選択肢の文面から「マージする」を読む
    expect(parseLandingReply('merge', `1. ${MERGE_LABEL}`)).toBe('merge');
    expect(GATED_LABELS).toContain(MERGE_LABEL);
  });

  it('実行を伴う選択肢は、どの reason でも、言葉では選べない', () => {
    for (const reason of Object.keys(REPLY_POLICY))
      for (const label of GATED_LABELS)
        expect(textChoosable(reason, label), `${reason}: ${label}`).toBe(false);
  });

  it('reason が分からない（記録が無い、知らない reason）なら、何も言葉では選べない', () => {
    for (const reason of [undefined, '', 'brand_new_reason', 'toString'])
      expect(textChoosable(reason, 'この操作なしで続ける')).toBe(false);
  });

  it('マージの確認では、マージだけが言葉で選べない', () => {
    expect(textChoosable('merge', 'マージする')).toBe(false);
    expect(textChoosable('merge', 'マージしないで終える')).toBe(true);
    expect(textChoosable('merge', '直してほしい点を書く')).toBe(true);
    // 文面が違えば、役割が分からないので言葉では選ばせない
    expect(textChoosable('merge', 'マージする。')).toBe(false);
  });

  it('許可の確認では、許可だけが言葉で選べない', () => {
    for (const reason of DEFAULT_WORKFLOW.escalation.always) {
      expect(textChoosable(reason, PERMIT_OPTION_TEXT)).toBe(false);
      expect(textChoosable(reason, 'この操作なしで続ける')).toBe(true);
    }
  });

  it('分身が文面を書く reason は、どの選択肢も言葉で選べる（実行を伴う文面を除く）', () => {
    for (const reason of ['agent', 'low_confidence', 'wontdo']) {
      expect(textChoosable(reason, 'B 案で進める')).toBe(true);
      expect(textChoosable(reason, PERMIT_OPTION_TEXT)).toBe(false);
      expect(textChoosable(reason, MERGE_LABEL)).toBe(false);
    }
  });

  it('PR を作る選択肢（もう一度試す、PR を再オープンした）は言葉で選べない', () => {
    expect(textChoosable(PR_FAILED_REASON, PR_RETRY_LABEL)).toBe(false);
    expect(textChoosable(PR_CLOSED_REASON, PR_REOPENED_LABEL)).toBe(false);
    expect(textChoosable(PR_FAILED_REASON, '方針を書いて指示する')).toBe(true);
  });
});

describe('core が組む確認の選択肢は、決めてある文面だけ', () => {
  const out = (o: Partial<StageOutput> = {}): StageOutput => ({
    summary_markdown: 'README に 1 行足した',
    outcome: 'advance',
    ...o,
  });
  const curl = {
    kind: 'external_send' as const,
    reason: 'x',
    command: 'Bash curl -s https://example.com',
  };
  const decision = {
    chosen: 'A 案',
    rationale: '早い',
    alternatives: [{ option: 'B 案', why_not: '遅い' }],
    confidence: 0.3,
  };
  const known = (reason: string) => {
    const rule = REPLY_POLICY[reason as keyof typeof REPLY_POLICY];
    return rule.options === 'agent'
      ? undefined
      : new Set([...rule.text, ...rule.button]);
  };
  const cases: [string, { options: { label: string }[] }][] = [
    ['open_pr', blockedEscalation('review', [{ op: curl }], out())],
    ['open_pr', blockedEscalation('review', [{ op: curl }], out(), true)],
    ['request_cap', requestCapEscalation('review', 2)],
    ['max_turns', maxTurnsEscalation('review', 60)],
    ['disagreement', disagreementEscalation('review', 3, '指摘')],
    ['reviewer', reviewerEscalation('review', '指摘')],
    ['review_gap', reviewGapEscalation('bug')],
    ['investigation_widen', investigationWidenEscalation('implementation')],
    ['no_route', noRouteEscalation('review', 'implementation')],
    ['review_blocked', dirtyEscalation(['a.txt'])],
    [PR_FAILED_REASON, prFailedEscalation('HTTP 500', 'b', 'main')],
    [PR_CLOSED_REASON, prClosedEscalation({ number: 3, url: 'u' })],
  ];
  it.each(cases)('%s の選択肢の文面は、すべて表にある', (reason, e) => {
    const labels = known(reason);
    expect(labels).toBeDefined();
    for (const o of e.options) {
      // 画面は「（推奨）」を外して読む
      const label = o.label.replace('（推奨）', '').trim();
      expect(labels, `${reason}: ${label}`).toContain(label);
    }
  });

  it('分身の判断の確認は、どの文面でも言葉で選べる', () => {
    for (const e of [
      uncertainEscalation('review', out({ decision })),
      uncertainEscalation('review', out()),
      wontdoEscalation('review', out()),
    ])
      for (const o of e.options)
        expect(textChoosable('agent', o.label)).toBe(true);
  });
});
