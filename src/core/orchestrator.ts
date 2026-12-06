import { execFile } from 'node:child_process';
import type {
  AuthCredentials,
  RunEvent,
  RunStatus,
  Stage,
  Ticket,
  TicketComment,
} from '../shared/types';
import { runAgent, type AgentEvent, type AgentRunResult } from './agent';
import { branchName, nextStage, ticketId, type TicketRef } from './domain';
import { augmentedPath } from './env';
import type { TwinHome } from './home';
import {
  REVIEW_SCHEMA,
  STAGE_SCHEMA,
  decisionComment,
  escalationComment,
  isReviewOutput,
  isStageOutput,
  reviewComment,
  reviewerPrompt,
  stageComment,
  stagePrompt,
  systemAppend,
  type StageOutput,
} from './prompts';
import type { Tracker } from './tracker';
import { loadWorkflow, renderTemplate, type Workflow } from './workflow';
import type { Workspaces } from './workspace';

/**
 * Orchestrator（仕様書 7 章）。1 つのチケットを「止まるところ」まで進める。
 * 止まるところ: done に達した / エスカレーションした / 失敗した / 予算の上限 / 本人の返答待ち / 中止
 *
 * 状態は GitHub Issue（ラベルとコメント）と TWIN_HOME にだけ持つ。途中で落ちても、次の実行で Issue から続きを再開できる。
 */

export interface OrchestratorDeps {
  tracker: Tracker;
  workspaces: Workspaces;
  home: TwinHome;
  auth: AuthCredentials;
  signal: AbortSignal;
  emit: (event: RunEvent) => void;
  /** テスト用に差し替えられるエージェント */
  agent?: typeof runAgent;
}

interface RunRecord {
  ticket: string;
  stage: Stage;
  role: 'lead' | 'reviewer';
  ok: boolean;
  costUsd: number;
  turns: number;
  at: string;
}

const MAX_STEPS = 14;

/** 今月使った費用 */
export function monthSpend(home: TwinHome, now = new Date()): number {
  const month = now.toISOString().slice(0, 7);
  return home
    .readJsonl<RunRecord>('runs.jsonl')
    .filter((r) => r.at.startsWith(month))
    .reduce((sum, r) => sum + (r.costUsd || 0), 0);
}

function runHook(script: string, cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'bash',
      ['-lc', script],
      {
        cwd,
        env: { ...process.env, PATH: augmentedPath(process.env.PATH) },
        timeout: 15 * 60_000,
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) =>
        error
          ? reject(new Error((stderr || error.message).trim()))
          : resolve(stdout),
    );
  });
}

/** 本人の返答: 最後のエスカレーションより後の、本人（owner）が書いた分身の印が無いコメント。Issue は他人も書けるので author で絞る */
export function humanRepliesAfterEscalation(
  comments: TicketComment[],
  owner: string,
): { escalation?: TicketComment; replies: TicketComment[] } {
  const escalation = [...comments]
    .reverse()
    .find((c) => c.author === owner && c.marker?.kind === 'escalation');
  if (!escalation) return { replies: [] };
  return {
    escalation,
    replies: comments.filter(
      (c) =>
        !c.byTwin && c.author === owner && c.createdAt > escalation.createdAt,
    ),
  };
}

export async function runTicket(
  ref: TicketRef,
  deps: OrchestratorDeps,
): Promise<RunStatus> {
  const { tracker, workspaces, home, signal } = deps;
  const agent = deps.agent ?? runAgent;
  const id = ticketId(ref);
  let ticket: Ticket | undefined;
  const emit = (kind: RunEvent['kind'], text: string) =>
    deps.emit({
      ticket: id,
      stage: ticket?.stage,
      kind,
      text,
      at: new Date().toISOString(),
    });
  const log = (kind: RunEvent['kind'], text: string) => {
    emit(kind, text);
    home.appendJsonl(`logs/${new Date().toISOString().slice(0, 10)}.jsonl`, {
      ticket: id,
      stage: ticket?.stage,
      event: kind,
      text,
      at: new Date().toISOString(),
    });
  };
  const record = (stage: Stage, role: RunRecord['role'], r: AgentRunResult) =>
    home.appendJsonl('runs.jsonl', {
      ticket: id,
      stage,
      role,
      ok: r.ok,
      costUsd: r.costUsd,
      turns: r.turns,
      at: new Date().toISOString(),
    } satisfies RunRecord);

  const config = home.loadConfig();
  if (!config.repos.includes(ref.repo)) {
    log(
      'error',
      `${ref.repo} は設定の repos にありません。設定に追加してください`,
    );
    return 'failed';
  }

  ticket = await tracker.getTicket(ref);
  if (ticket.state === 'closed') {
    log('info', 'Issue は閉じています');
    return 'done';
  }
  if (ticket.stage === 'done') {
    log('info', '完了しています（マージ待ち）');
    return 'done';
  }

  let comments = await tracker.getComments(ref);
  let notes: string[] = [];

  // エスカレーション中なら、本人の返答を待つ（11.2）
  if (ticket.needsHuman) {
    const { escalation, replies } = humanRepliesAfterEscalation(
      comments,
      await tracker.viewer(),
    );
    if (!replies.length) {
      log(
        'info',
        '本人の返答待ちです。Issue に返信してから、もう一度実行してください',
      );
      return 'waiting';
    }
    const answer = replies.map((r) => r.body.trim()).join('\n\n');
    notes.push(`本人の返答（${escalation?.url ?? ''}）: ${answer}`);
    home.appendJsonl('feedback.jsonl', {
      decision: escalation?.marker?.attrs.id,
      signal: 'comment',
      text: answer,
      source_url: replies.at(-1)?.url,
      harvested_at: new Date().toISOString(),
      applied: false,
    });
    ticket = await tracker.setNeedsHuman(ticket, false);
    log('info', '本人の返答を受け取りました。続きから進めます');
  }

  // ステージのラベルが無ければ ① から（6.1）
  if (!ticket.labels.some((l) => l.startsWith('twin:')))
    ticket = await tracker.setStage(ticket, 'problem');

  // ワークスペース（8 章）
  const branch = branchName(ref, config.defaults.branch_prefix);
  log('info', `ワークスペースを用意しています（${branch}）`);
  const known = home.readJsonl<{ branch: string; path: string }>(
    'state/workspaces.jsonl',
  );
  const workspace = await workspaces.ensure(
    ref.repo,
    branch,
    config.defaults.base_branch,
  );
  const workflow: Workflow = loadWorkflow(workspace);
  if (!known.some((w) => w.branch === branch && w.path === workspace)) {
    home.appendJsonl('state/workspaces.jsonl', {
      ticket: id,
      branch,
      path: workspace,
    });
    if (workflow.hooks.after_create) {
      log('info', 'after_create を実行しています');
      await runHook(workflow.hooks.after_create, workspace);
    }
  }
  if (workflow.hooks.before_run)
    await runHook(workflow.hooks.before_run, workspace).catch((e) =>
      log('error', `before_run: ${String(e)}`),
    );
  log('info', `ワークスペース: ${workspace}（WORKFLOW: ${workflow.source}）`);

  const guardBase = {
    workspace,
    baseBranch: config.defaults.base_branch,
    escalateOn: workflow.escalation.always,
    autonomy: config.autonomy,
  };
  const runStartSpend = monthSpend(home);
  const onAgentEvent = (e: AgentEvent) =>
    emit(
      e.kind === 'denied' ? 'denied' : e.kind === 'tool' ? 'tool' : 'agent',
      e.text,
    );

  const escalate = async (
    reason: string,
    e: { question: string; options: string[]; recommended?: number },
    summary?: string,
  ) => {
    const n =
      comments.filter((c) => c.marker?.kind === 'escalation').length + 1;
    await tracker.comment(
      ref,
      escalationComment(
        `e-${ref.repo.replace('/', '-')}-${ref.number}-${n}`,
        reason,
        e,
        summary,
      ),
    );
    ticket = await tracker.setNeedsHuman(ticket as Ticket, true);
    log('escalated', `本人に確認: ${e.question}`);
    return 'escalated' as const;
  };

  for (let step = 0; step < MAX_STEPS; step++) {
    if (signal.aborted) {
      log('info', '中止しました');
      return 'canceled';
    }
    const stage = ticket.stage;
    if (stage === 'done') {
      log('done', '完了しました（マージは本人が行います）');
      return 'done';
    }

    // 予算（9.4）
    const spent = monthSpend(home);
    const budget = config.claude.monthly_budget_usd;
    if (spent >= budget) {
      log(
        'error',
        `今月の予算（$${budget}）に達しました（使用 $${spent.toFixed(2)}）。設定で上限を変えるまで止めます`,
      );
      return 'budget';
    }
    const runSpent = spent - runStartSpend;
    if (runSpent >= config.claude.run_budget_usd) {
      log(
        'error',
        `1 回の実行の予算（$${config.claude.run_budget_usd}）に達しました。もう一度実行すると続きから進めます`,
      );
      return 'budget';
    }
    const allowance = Math.max(
      0.5,
      Math.min(budget - spent, config.claude.run_budget_usd - runSpent),
    );

    const repoInstructions = await renderTemplate(workflow.template, {
      ticket: {
        id,
        repo: ref.repo,
        number: ref.number,
        title: ticket.title,
        body: ticket.body,
        url: ticket.url,
      },
      stage,
      attempt: step + 1,
      profile: home.profile(),
    });

    log('stage', `${stage} を進めます`);
    const lead = await agent({
      prompt: stagePrompt({
        ticket,
        stage,
        comments,
        workspace,
        branch,
        baseBranch: config.defaults.base_branch,
        autonomy: config.autonomy,
        repoInstructions,
        notes,
      }),
      systemAppend: systemAppend(home.profile()),
      cwd: workspace,
      auth: deps.auth,
      guard: guardBase,
      schema: STAGE_SCHEMA as unknown as Record<string, unknown>,
      maxTurns: workflow.agent.max_turns ?? config.claude.max_turns,
      model: config.claude.model,
      maxBudgetUsd: allowance,
      signal,
      onEvent: onAgentEvent,
    });
    record(stage, 'lead', lead);
    if (!lead.ok || !isStageOutput(lead.output)) {
      if (signal.aborted) return 'canceled';
      if (lead.error === 'error_max_turns') {
        return escalate('max_turns', {
          question: `${stage} のステージがターン数の上限に達しました。どう進めますか？`,
          options: [
            '上限を上げて続ける',
            'ここまでの内容で次に進める',
            '方針を指示する（返信に書く）',
          ],
        });
      }
      log(
        'error',
        `エージェントが失敗しました: ${lead.error ?? '出力の形が違います'}`,
      );
      return 'failed';
    }
    const out: StageOutput = lead.output;
    notes = [];

    await tracker.comment(ref, stageComment(stage, out, `r${step + 1}`));
    if (out.decision) {
      const n =
        comments.filter((c) => c.marker?.kind === 'decision').length + 1;
      await tracker.comment(
        ref,
        decisionComment(
          `d-${ref.repo.replace('/', '-')}-${ref.number}-${n}`,
          stage,
          out.decision,
        ),
      );
    }

    // 止めた操作があれば本人に回す（9.3）
    if (lead.blocked.length && out.outcome !== 'escalate') {
      const b = lead.blocked[0]!;
      return escalate(b.kind, {
        question: `次の操作は本人の確認が必要なため止めました: \`${b.command}\`（${b.reason}）。実行してよいですか？`,
        options: [
          '実行してよい（本人が実行する）',
          '実行しないで進める',
          '方針を指示する（返信に書く）',
        ],
      });
    }
    if (
      out.outcome === 'escalate' ||
      (out.decision?.confidence === 'low' && out.outcome === 'advance')
    ) {
      return escalate(
        out.outcome === 'escalate' ? 'agent' : 'low_confidence',
        out.escalation ?? {
          question: '判断に自信が持てません。どの方針で進めますか？',
          options: out.decision
            ? [
                out.decision.chosen,
                ...out.decision.alternatives.map((a) => a.option),
              ]
            : ['このまま進める', '方針を指示する（返信に書く）'],
          recommended: 1,
        },
      );
    }
    if (out.outcome === 'wontdo') {
      return escalate(
        'wontdo',
        out.escalation ?? {
          question:
            '「やらない（今はやらない）」と結論しました。この結論でよいですか？',
          options: [
            'やらない（Issue を閉じる。本人が閉じる）',
            'やる。課題を見直して進める',
            '方針を指示する（返信に書く）',
          ],
          recommended: 1,
        },
      );
    }
    if (out.outcome === 'back') {
      const to: Stage =
        out.back_to ?? (stage === 'review' ? 'implementation' : 'solutions');
      log('stage', `${to} に戻ります`);
      ticket = await tracker.setStage(ticket, to);
      comments = await tracker.getComments(ref);
      continue;
    }

    // AI レビュー（10 章）
    if (stage === 'selection' || stage === 'review') {
      comments = await tracker.getComments(ref);
      const pastRounds = comments.filter(
        (c) =>
          c.marker?.kind === 'review' &&
          c.marker.attrs.gate === stage &&
          c.marker.attrs.verdict !== 'approve',
      ).length;
      if (pastRounds >= workflow.review.max_rounds) {
        return escalate('disagreement', {
          question: `AI レビューで ${pastRounds} 回合意できませんでした。どう進めますか？`,
          options: [
            '実装役の案で進める',
            'レビュアーの指摘に従う',
            '方針を指示する（返信に書く）',
          ],
        });
      }
      log('stage', `AI レビュー（${stage}）`);
      const reviewer = await agent({
        prompt: reviewerPrompt({
          ticket,
          gate: stage,
          comments,
          workspace,
          baseBranch: config.defaults.base_branch,
        }),
        systemAppend: systemAppend(home.profile()),
        cwd: workspace,
        auth: deps.auth,
        guard: { ...guardBase, readOnly: true },
        schema: REVIEW_SCHEMA as unknown as Record<string, unknown>,
        maxTurns: 30,
        model: config.claude.model,
        maxBudgetUsd: allowance,
        signal,
        onEvent: onAgentEvent,
      });
      record(stage, 'reviewer', reviewer);
      if (!reviewer.ok || !isReviewOutput(reviewer.output)) {
        if (signal.aborted) return 'canceled';
        log(
          'error',
          `レビュアーが失敗しました: ${reviewer.error ?? '出力の形が違います'}`,
        );
        return 'failed';
      }
      const r = reviewer.output;
      await tracker.comment(ref, reviewComment(stage, r, pastRounds + 1));
      if (r.verdict === 'escalate') {
        return escalate(
          'reviewer',
          {
            question:
              'AI レビュアーが本人の判断を求めています。どう進めますか？',
            options: ['このまま進める', '方針を指示する（返信に書く）'],
          },
          r.findings_markdown,
        );
      }
      if (r.verdict !== 'approve') {
        const to: Stage =
          r.verdict === 'reselect' || stage === 'selection'
            ? 'solutions'
            : 'implementation';
        notes = [`AI レビュアーの指摘（${r.verdict}）: ${r.findings_markdown}`];
        log('stage', `レビューの指摘を受けて ${to} に戻ります`);
        ticket = await tracker.setStage(ticket, to);
        comments = await tracker.getComments(ref);
        continue;
      }
    }

    const next = nextStage(stage);
    ticket = await tracker.setStage(ticket, next);
    comments = await tracker.getComments(ref);
    log('stage', `${next} に進みました`);
  }
  log(
    'info',
    '1 回の実行の上限に達しました。もう一度実行すると続きから進めます',
  );
  return 'paused';
}
