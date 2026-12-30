import { describe, expect, it } from 'vitest';
import { parseLandingReply } from '../src/core/landing';
import { PR_CLOSED_REASON, PR_FAILED_REASON } from '../src/core/pull-request';
import { REASON_POLICY } from '../src/shared/ask-group';
import { PERMIT_OPTION_TEXT } from '../src/shared/permit';
import {
  GATED_LABELS,
  PR_REOPENED_LABEL,
  PR_RETRY_LABEL,
  REPLY_POLICY,
  MAX_TURNS_RERUN_LABEL,
  MERGE_LABEL,
  directionRoute,
  textChoosable,
} from '../src/shared/reply-policy';
import { maxTurnsEscalation } from '../src/core/escalation-fallbacks';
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

  it('上限の確認の 1 番目は、プログラムが上限を変えないことを言い、ボタンだけで選べる', () => {
    const [rerun] = maxTurnsEscalation('implementation', 60).options;
    expect(rerun!.label).toBe(MAX_TURNS_RERUN_LABEL);
    expect(rerun!.consequence).toContain('上限は変えません');
    expect(GATED_LABELS).toContain(MAX_TURNS_RERUN_LABEL);
    expect(textChoosable('max_turns', MAX_TURNS_RERUN_LABEL)).toBe(false);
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

describe('仕様の承認（spec_approval）', () => {
  it('「承認する」はボタンだけ。「直してほしい」「やめる」は言葉で選べる', () => {
    expect(GATED_LABELS).toContain('承認する');
    expect(textChoosable('spec_approval', '承認する')).toBe(false);
    expect(textChoosable('spec_approval', 'やめる')).toBe(true);
    expect(textChoosable('spec_approval', '直してほしい')).toBe(true);
  });

  it('選択肢を選ばない文は、「直してほしい」の入力として渡す（承認にもやめるにもしない）', () => {
    expect(
      directionRoute('spec_approval', [
        { number: 1, text: '承認する', needsInput: false },
        { number: 2, text: '直してほしい', needsInput: true },
        { number: 3, text: 'やめる', needsInput: false },
      ]),
    ).toEqual({ kind: 'option', number: 2 });
  });
});
