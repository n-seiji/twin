import { describe, expect, it } from 'vitest';
import { denialMessage } from '../src/core/agent';

describe('denialMessage', () => {
  it('本人の確認が要る操作で止めたら、繰り返さず、別の手段があればそれで済ませ、blocked_actions に番号つきで書くよう伝える', () => {
    const m = denialMessage(
      {
        behavior: 'deny',
        reason: 'ベースブランチへのマージ・push は本人の確認が必要です',
        escalation: 'merge_to_base',
      },
      2,
    );
    expect(m).toContain('許された範囲に別の手段があれば');
    expect(m).toContain('blocked_actions');
    expect(m).toContain('ref は 2');
    expect(m).toContain('needed');
    expect(m).toContain(
      'ベースブランチへのマージ・push は本人の確認が必要です',
    );
    expect(m).toContain('試さないでください');
    expect(m).toContain('"escalate"');
    expect(m).toContain('background');
  });

  it('本人に回さない拒否は理由だけを返す', () => {
    expect(
      denialMessage({
        behavior: 'deny',
        reason: 'レビュアーはファイルを書き換えられません',
      }),
    ).toBe('レビュアーはファイルを書き換えられません');
  });
});
