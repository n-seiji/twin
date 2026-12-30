import { describe, expect, it } from 'vitest';
import {
  REASON_POLICY,
  isBundlableReason,
  askGroupOf,
  isLandingReason,
  LANDING_REASONS,
} from '../src/shared/ask-group';
import { readFileSync } from 'node:fs';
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

/** orchestrator.ts の escalate(...) の第 1 引数に書かれた reason の文字列を、すべて拾う */
function escalateReasons(source: string): string[] {
  const found: string[] = [];
  for (const m of source.matchAll(/\bescalate\(/g)) {
    let depth = 1;
    let i = m.index! + m[0].length;
    let arg = '';
    for (; i < source.length && depth > 0; i++) {
      const ch = source[i]!;
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      else if (ch === ',' && depth === 1) break;
      arg += ch;
    }
    // 三項演算子の条件（outcome === 'escalate'）に出る文字列は、reason ではない
    arg = arg.replace(/===\s*'[a-z_]+'/g, '');
    for (const lit of arg.matchAll(/'([a-z_]+)'/g)) found.push(lit[1]!);
  }
  return found;
}

describe('REASON_POLICY（まとめてよい reason の決め）', () => {
  const orchestrator = readFileSync('src/core/orchestrator.ts', 'utf8');
  const landing = readFileSync('src/core/landing.ts', 'utf8');
  const emitted = new Set([
    ...escalateReasons(orchestrator),
    ...[...landing.matchAll(/\breason: '([a-z_]+)'/g)].map((m) => m[1]!),
    ...DEFAULT_WORKFLOW.escalation.always,
    ...LANDING_REASONS,
  ]);

  it('core が相談に付ける reason は、すべて、まとめるかどうかを決めてある（新しい reason を足したらここで落ちる）', () => {
    expect(emitted.size).toBeGreaterThan(10);
    for (const reason of emitted)
      expect(Object.keys(REASON_POLICY), reason).toContain(reason);
  });

  it('決めてあるのに、core がもう出さない reason は残さない', () => {
    for (const reason of Object.keys(REASON_POLICY))
      expect([...emitted], reason).toContain(reason);
  });

  it('まとめてよいのは、着地の確認（merge、merge_head）とガードの許可だけ', () => {
    const bundled = Object.keys(REASON_POLICY).filter(isBundlableReason);
    expect(bundled.sort()).toEqual(
      ['merge', 'merge_head', ...DEFAULT_WORKFLOW.escalation.always].sort(),
    );
  });

  it('モデルが文面を書く reason と、知らない reason は、まとめない', () => {
    for (const r of ['agent', 'low_confidence', 'wontdo', 'merge_blocked'])
      expect(isBundlableReason(r)).toBe(false);
    expect(isBundlableReason('brand_new_reason')).toBe(false);
    expect(isBundlableReason(undefined)).toBe(false);
  });
});

describe('仕様の承認の相談', () => {
  it('文面は固定だが 1 件ごとに仕様が違うので、まとめない', () => {
    expect(REASON_POLICY.spec_approval).toBe('never');
    expect(isBundlableReason('spec_approval')).toBe(false);
    expect(askGroupOf('spec_approval')).toBe('stuck');
  });
});
