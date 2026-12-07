import { describe, expect, it } from 'vitest';
import {
  askGroupOf,
  isLandingReason,
  LANDING_REASONS,
} from '../src/shared/ask-group';
import { parseLandingReply } from '../src/core/landing';
import { DEFAULT_WORKFLOW } from '../src/core/workflow';

describe('askGroupOf（何の答えを待っているか）', () => {
  it('マージするかどうかを聞く着地の確認（merge、merge_head）はマージの確認', () => {
    expect(askGroupOf('merge')).toBe('merge');
    expect(askGroupOf('merge_head')).toBe('merge');
  });

  it('ガードが止めた操作の種類は、すべて許可の確認', () => {
    for (const kind of DEFAULT_WORKFLOW.escalation.always)
      expect(askGroupOf(kind)).toBe('permission');
  });

  it('マージの選択肢が無い merge_blocked と、それ以外、種類が分からないものは、分身が進められない', () => {
    for (const reason of [
      'merge_blocked',
      'agent',
      'wontdo',
      'low_confidence',
      'review_gap',
      'max_turns',
      undefined,
    ])
      expect(askGroupOf(reason)).toBe('stuck');
  });
});

describe('着地の reason と分類が食い違わない', () => {
  it('landing が出す reason は、すべて分類が決めている（merge 系は merge、残りは stuck）', () => {
    for (const reason of LANDING_REASONS) {
      expect(isLandingReason(reason)).toBe(true);
      // landing に選択肢の表があること（無ければ parseLandingReply が落ちる）
      expect(() => parseLandingReply(reason, '1')).not.toThrow();
      expect(askGroupOf(reason)).toBe(
        reason === 'merge_blocked' ? 'stuck' : 'merge',
      );
    }
  });

  it('landing が扱わない reason は着地ではない', () => {
    for (const reason of ['open_pr', 'agent', '', undefined])
      expect(isLandingReason(reason)).toBe(false);
  });
});
