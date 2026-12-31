import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runAgent } from '../../src/core/agent';
import { stagePrompt, stageSchema } from '../../src/core/prompts';
import { parseTicketSummary } from '../../src/core/ticket-summary';
import { parseEscalation } from '../../src/shared/escalation';
import type { Ticket, TicketComment } from '../../src/shared/types';

/**
 * 本物のモデルが、ステージの指示どおりに ticket_summary（話し言葉の 1〜2 文）を書くかを確かめる。1 回、数セントかかる。
 *   TWIN_LIVE=1 TWIN_LIVE_SUMMARY=1 pnpm vitest run test/live/ticket-summary.test.ts
 * 道具は使わせない（構造化出力は道具の 1 つなので、道具なしでは動かない。経緯を文章で渡して、使わず答えるよう指示する）。認証はサブスクリプション
 */
const ticket: Ticket = {
  id: 'me/app#38',
  repo: 'me/app',
  number: 38,
  title: '再起動すると進行中のチケットが止まったままになる',
  body: 'アプリを再起動したあと、前に動いていたチケットが「実行中」のまま動かなくなる。',
  author: 'me',
  url: 'https://github.com/me/app/issues/38',
  state: 'open',
  labels: [],
  stage: 'review',
  kind: 'bug',
  route: ['problem', 'implementation', 'review', 'report', 'done'],
  needsHuman: false,
  updatedAt: '2026-12-09T00:00:00Z',
};
const comment = (id: number, body: string): TicketComment => ({
  id,
  author: 'me',
  body,
  url: '',
  createdAt: '2026-12-09T00:00:00Z',
  byTwin: true,
  marker: { kind: 'stage', attrs: {} },
  thumbsUp: 0,
  thumbsDown: 0,
});

describe.skipIf(!process.env.TWIN_LIVE || !process.env.TWIN_LIVE_SUMMARY)(
  'ticket_summary（本物のモデル）',
  () => {
    it('レビューのステージで、話し言葉の短い要約を書く', async () => {
      void parseEscalation;
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-live-sum-'));
      const result = await runAgent({
        prompt:
          stagePrompt({
            ticket,
            stage: 'review',
            kind: 'bug',
            comments: [
              comment(
                1,
                '## 課題\n原因は、起動時に status=running のまま残った行を `recoverRuns()` が拾っていないこと（src/core/orchestrator.ts:412）。再起動で子プロセスは死ぬので、行だけが残る。',
              ),
              comment(
                2,
                '## 実装\n起動時に running の行を failed に更新する処理を足した。テスト 4 件を追加し、全部通った。PR #51 を作成。CI は通過。',
              ),
            ],
            workspace: dir,
            branch: 'twin/app-38',
            baseBranch: 'main',
            autonomy: 'supervised',
            repoInstructions: '',
            notes: [],
          }) +
          '\n\n（この確認では、ファイルやコマンドの道具は使わないでください。上の経緯だけから、レビューの成果として advance で答えてください）',
        systemAppend: '',
        cwd: dir,
        twinHome: dir,
        auth: { mode: 'subscription' },
        guard: { workspace: dir, baseBranch: 'main' },
        schema: stageSchema('review'),
        maxTurns: 6,
        maxBudgetUsd: 1.5,
        signal: new AbortController().signal,
        onEvent: () => {},
      });
      console.log('RAW output', JSON.stringify(result.output, null, 2));
      const out = result.output as { ticket_summary?: unknown };
      const summary = parseTicketSummary(out?.ticket_summary);
      console.log('ticket_summary:', summary);
      expect(result.ok, result.error).toBe(true);
      expect(summary).toBeTruthy();
      // 話し言葉で、記法や ID を持ち込まず、いまの状況（PR、CI、本人への確認）は書かない
      expect(summary).not.toMatch(/[#*`]|https?:|\.ts/);
      expect(summary).not.toMatch(/PR|CI|マージしてよい/);
    }, 180_000);
  },
);
