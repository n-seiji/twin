import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach } from 'vitest';
import { TwinHome } from '../src/core/home';
import { runTicket } from '../src/core/orchestrator';
import {
  reviewComment,
  stageComment,
  type ReviewOutput,
} from '../src/core/prompts';
import { Tracker, type GhApi } from '../src/core/tracker';
import type { Autonomy, RunEvent } from '../src/shared/types';
import {
  HEAD_SHA,
  advance,
  approve,
  fakeExec,
  fakeSandboxSpawn,
  fakeGitHub,
  fakeWorkspaces,
  scriptedAgent,
} from './helpers';

/** 着地のテストの共通の準備。テストごとに TWIN_HOME と作業用のコピーを作り直す */
export function landingEnv() {
  const env = {
    home: undefined as unknown as TwinHome,
    workspace: '',
    github: undefined as unknown as ReturnType<typeof fakeGitHub>,
    /** サンドボックス越しに起動したコマンド */
    sandbox: undefined as unknown as ReturnType<typeof fakeSandboxSpawn>,
    /** 本物と同じく `gh pr ready` で draft が外れる exec */
    exec: (
      state: Parameters<typeof fakeExec>[0] & { workflow?: string } = {},
    ) => {
      // WORKFLOW.md は GitHub のベースブランチから読む
      const { workflow, ...rest } = state;
      if (workflow !== undefined) env.github.setWorkflow(workflow);
      return fakeExec({ github: env.github, ...rest });
    },
    gitHub() {
      env.github = fakeGitHub();
      return env.github;
    },
    setAutonomy(autonomy: Autonomy) {
      env.home.saveConfig({
        ...env.home.loadConfig(),
        repos: ['me/app'],
        autonomy,
      });
    },
    run(
      gh: GhApi,
      agent = scriptedAgent([]).agent,
      exec = env.exec().exec,
      events: RunEvent[] = [],
      /** 実行の依存の差し替え（共有の鍵、中止の合図、作業用のコピーなど） */
      extra: Partial<Parameters<typeof runTicket>[1]> = {},
    ) {
      const workspaces = fakeWorkspaces(() => env.workspace);
      return runTicket(
        { repo: 'me/app', number: 1 },
        {
          tracker: new Tracker(gh),
          workspaces,
          home: env.home,
          auth: { mode: 'subscription' },
          signal: new AbortController().signal,
          emit: (e) => events.push(e),
          agent,
          exec,
          sandboxSpawn: env.sandbox.spawn,
          sleep: async () => {},
          ...extra,
        },
      );
    },
    /** 分身が書いたレビューのコメントに対応する、承認の記録（分身の本体がコメントと一緒に残す） */
    record(commentId: number, over: Record<string, unknown> = {}) {
      env.home.appendJsonl('state/approvals.jsonl', {
        ticket: 'me/app#1',
        commentId,
        gate: 'review',
        verdict: 'approve',
        head: HEAD_SHA,
        human_review: 'not_needed',
        // 承認したときの PR の番号（openPull の既定）。分身の本体は、承認の記録に PR の番号を結びつける
        pr: 7,
        ...over,
      });
    },
    /** 本人がアプリで答えた返答（Issue にコメントを書き、分身の本体が答えを記録する）。GitHub に直接書いた返答は g.reply だけ */
    answer(g: ReturnType<typeof fakeGitHub>, text: string) {
      const consultation = g.comments.findLast((c) =>
        c.body.startsWith('<!-- twin:escalation'),
      );
      g.reply(text);
      env.home.appendJsonl('state/answers.jsonl', {
        ticket: 'me/app#1',
        commentId: g.comments.length,
        consultationCommentId: consultation?.id,
      });
    },
    /** answer と同じで、選んだ選択肢の番号も記録する（アプリは、答えが選択肢の行に一致したときだけ番号を記録する） */
    answerOption(
      g: ReturnType<typeof fakeGitHub>,
      option: number,
      text: string,
    ) {
      const consultation = g.comments.findLast((c) =>
        c.body.startsWith('<!-- twin:escalation'),
      );
      g.reply(text);
      env.home.appendJsonl('state/answers.jsonl', {
        ticket: 'me/app#1',
        commentId: g.comments.length,
        consultationCommentId: consultation?.id,
        option,
      });
    },
    /** 実装のレビューが承認され、結果共有まで済んだところ（あとは着地だけ）の Issue。承認の記録も付ける */
    atLanding(
      review: ReviewOutput = approve,
      head: string | null = HEAD_SHA,
      recorded = true,
    ) {
      const g = env.gitHub();
      g.issue.labels = [
        { name: 'twin' },
        { name: 'twin:kind/bug' },
        { name: 'twin:report' },
      ];
      g.reply(stageComment('implementation', advance('実装した'), 'r1'));
      g.reply(reviewComment('review', review, 1, head ?? undefined));
      if (recorded)
        env.record(g.comments.length, {
          verdict: review.verdict,
          head: head ?? undefined,
          human_review: review.human_review,
        });
      g.reply(stageComment('report', advance('まとめ'), 'r2'));
      return g;
    },
  };
  beforeEach(() => {
    env.home = new TwinHome(
      fs.mkdtempSync(path.join(os.tmpdir(), 'twin-land-')),
    );
    env.home.ensure();
    env.workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-land-ws-'));
    env.github = fakeGitHub();
    env.sandbox = fakeSandboxSpawn();
  });
  return env;
}

export const labelsOf = (g: ReturnType<typeof fakeGitHub>) =>
  g.issue.labels.map((l) => l.name);
export const lastBody = (g: ReturnType<typeof fakeGitHub>) =>
  g.comments.at(-1)!.body;
