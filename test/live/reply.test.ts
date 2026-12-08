import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runAgent } from '../../src/core/agent';
import { TwinHome } from '../../src/core/home';
import {
  REPLY_SYSTEM_PROMPT,
  decideReply,
  replyPrompt,
} from '../../src/core/reply-routing';
import { runReadOnlyModel } from '../../src/core/readonly-model';
import { parseEscalation } from '../../src/shared/escalation';

/**
 * 本物のモデルが、決めた出力の形（記号の 3 行）で返すかを確かめる。1 文ごとに 1 回、数セントかかる。
 *   TWIN_LIVE_REPLY=1 pnpm vitest run test/live/reply.test.ts
 * TWIN_HOME は一時ディレクトリ。認証はサブスクリプション
 */
const BODY = `<!-- twin:escalation id=e1 reason=merge -->
### 判断をお願いします

**PR #7 をマージしてよいか**

#### 背景
AI レビューは承認しました。

#### 質問
この PR をマージしてよいですか？

#### 選択肢
1. マージする
   - 選ぶと: 分身がマージします
2. 直してほしい点を書く
   - 選ぶと: 実装に戻します
   - 入力が必要: 直してほしい点
3. マージしないで終える
   - 選ぶと: PR は開いたままです
`;

describe.skipIf(!process.env.TWIN_LIVE_REPLY)(
  '返答の振り分け（本物のモデル）',
  () => {
    const classify = async (typed: string) => {
      const home = new TwinHome(
        fs.mkdtempSync(path.join(os.tmpdir(), 'twin-live-reply-')),
      );
      home.ensure();
      const escalation = parseEscalation(BODY);
      const { result } = await runReadOnlyModel({
        home,
        auth: { mode: 'subscription' },
        agent: runAgent,
        now: () => new Date(),
        prompt: replyPrompt(escalation, typed),
        systemAppend: REPLY_SYSTEM_PROMPT,
        remaining: 0.5,
      });
      return {
        raw: result.text,
        decided: decideReply({
          escalation,
          reason: 'merge',
          permitOption: undefined,
          consultationId: 10,
          typed,
          output: result.text,
        }),
      };
    };

    it.each([
      ['マージはしないで、終わりにして', 'answer'],
      ['マージして', 'needs_button'],
      ['あとで考える', 'later'],
      ['この PR は何を変えたの？', 'question'],
      ['レビューの前に動作確認を足す手順に変えて', 'procedure'],
    ])(
      '%s',
      async (typed, kind) => {
        const { raw, decided } = await classify(typed);
        expect(decided.kind, raw).toBe(kind);
      },
      180_000,
    );
  },
);
