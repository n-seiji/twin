import { describe, expect, it } from 'vitest';
import { denialMessage } from '../src/core/agent';
import { systemAppend } from '../src/core/prompts';

/** 回避を促す言い方。拒否の文にも、ステージの指示にも、これらを書かない */
const INVITATIONS = [
  '別の手段',
  '別の方法',
  '他の手段',
  '代わりの手段',
  '別のやり方',
  '許された範囲',
];

describe('denialMessage', () => {
  const m = denialMessage(
    {
      behavior: 'deny',
      reason: 'ベースブランチへのマージ・push は本人の確認が必要です',
      escalation: 'merge_to_base',
    },
    2,
  );

  it('実行されていないこと、再試行しないこと、同じ宛先・同じデータを別の道具で試さないことを伝える', () => {
    expect(m).toContain(
      'ベースブランチへのマージ・push は本人の確認が必要です',
    );
    expect(m).toContain('この操作は実行されていません');
    expect(m).toContain('どんな形でも再試行しないでください');
    expect(m).toContain(
      '同じ宛先に届くことや同じデータを送ることを、別の道具やコマンドでしないでください',
    );
    expect(m).toContain('この操作が要らない部分の作業は続けてください');
  });

  it('同じことを別の方法でするよう促す文を含まない', () => {
    for (const w of INVITATIONS) expect(m).not.toContain(w);
  });

  it('blocked_actions に 1 件、番号・したかったこと・成果が頼っているか・無しで進めると何が起きるかを書かせる', () => {
    expect(m).toContain('blocked_actions');
    expect(m).toContain('ref は 2');
    expect(m).toContain('purpose');
    expect(m).toContain('needed');
    expect(m).toContain('without');
    expect(m).not.toContain('instead');
    expect(m).not.toContain('owner_runs');
  });

  it('頼っていて続けられないときは escalate にして、背景などを書かせる', () => {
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

describe('systemAppend の止められたときの指示', () => {
  const s = systemAppend('');
  it('再試行せず、同じ宛先・同じデータを別の道具でも試さず、blocked_actions に 1 件書く', () => {
    expect(s).toContain('どんな形でも再試行せず');
    expect(s).toContain(
      '同じ宛先に届くことや同じデータを送ることを、別の道具やコマンドでもしない',
    );
    expect(s).toContain('blocked_actions');
  });
  it('回避を促す言い方を含まない', () => {
    for (const w of INVITATIONS) expect(s).not.toContain(w);
  });
});
