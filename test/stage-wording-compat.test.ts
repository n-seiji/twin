import { describe, expect, it } from 'vitest';
import { parseEscalation } from '../src/shared/escalation';
import {
  GATED_LABELS,
  MAX_TURNS_RERUN_LABEL,
  textChoosable,
} from '../src/shared/reply-policy';

/**
 * 本人の言い方を「ステージ」から「段階」に統一する前に GitHub に書いた確認は、そのまま残っていて、本人が答える。
 * 文面を読み戻す側（parseEscalation、textChoosable）は、「ステージ」が入ったコメントも、前と同じに読む。
 * 選択肢の文面を照合する表（REPLY_POLICY）は、もともと「ステージ」を含まない
 */
const OLD_MAX_TURNS_COMMENT = `<!-- twin:escalation id=e1 reason=max_turns -->
### 判断をお願いします

**実装: 上限に達した。どう進めるか**

#### 背景
実装のステージが、決められたターン数（30 ターン）を使っても終わりませんでした。このステージの途中の内容は Issue に出ていません。

#### 質問
どう進めますか？

#### 選択肢
1. 同じ段階をもう一度進める
   - 選ぶと: ターン数の上限は変えません（変えるなら、設定で）。同じステージをもう一度実行します。費用はその分かかります。
2. ここまでの内容で次に進める
   - 選ぶと: 作業ブランチにあるものを前提に、返信を踏まえて同じステージを続けます。
3. 方針を指示する（返信に書く）

#### 推奨の理由
費用と進み具合によって答えが変わるので、勧める案はありません。
アプリで答えると、続きから進みます。`;

describe('「ステージ」と書いた、投稿済みの確認', () => {
  const parsed = parseEscalation(OLD_MAX_TURNS_COMMENT);

  it('見出しごとに、前と同じに読める（文中の「ステージ」は本文として残る）', () => {
    expect(parsed.structured).toBe(true);
    expect(parsed.headline).toBe('実装: 上限に達した。どう進めるか');
    expect(parsed.background).toContain('実装のステージが');
    expect(parsed.options.map((o) => o.text)).toEqual([
      MAX_TURNS_RERUN_LABEL,
      'ここまでの内容で次に進める',
      '方針を指示する（返信に書く）',
    ]);
    expect(parsed.options[0]!.consequence).toContain(
      '同じステージをもう一度実行します',
    );
  });

  it('読み戻した選択肢の文面の、言葉で選べるかどうかは変わらない', () => {
    const choosable = parsed.options.map((o) =>
      textChoosable('max_turns', o.text),
    );
    // 「同じ段階をもう一度進める」はボタンだけ。あとの 2 つは文で選べる
    expect(choosable).toEqual([false, true, true]);
    expect(GATED_LABELS).toContain(parsed.options[0]!.text);
  });

  it('分身が文面を書く確認の選択肢が「ステージ」を含んでいても、言葉で選べる', () => {
    const agentWritten = parseEscalation(
      OLD_MAX_TURNS_COMMENT.replace('reason=max_turns', 'reason=agent').replace(
        '2. ここまでの内容で次に進める',
        '2. 同じステージをやり直す',
      ),
    );
    expect(agentWritten.options[1]!.text).toBe('同じステージをやり直す');
    expect(textChoosable('agent', agentWritten.options[1]!.text)).toBe(true);
  });
});
