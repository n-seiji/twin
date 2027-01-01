import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AuthCredentials } from '../shared/types';
import { runAgent, type AgentRunOptions, type AgentRunResult } from './agent';
import type { TwinHome } from './home';
import { monthSpend, type RunRecord } from './orchestrator';

/**
 * 道具を渡さない 1 回のモデル呼び出し（「分身に聞く」と「返答の振り分け」が使う）。
 * 読むだけで何も動かさない。道具なし、MCP なし、1 ターン、予算の確認、時間切れ、費用の記録までを 1 か所に置き、
 * 呼ぶ側ごとに安全の条件がずれないようにする。
 */

/** 1 回の呼び出しに使ってよい費用の上限。材料を渡して答えさせるだけなので、実行より小さい */
export const CHAT_MAX_BUDGET_USD = 0.5;
/** 道具が無いので 1 ターンで終わる */
const CHAT_MAX_TURNS = 1;
/** モデルの呼び出しを待つ上限。これを過ぎたら中止して、質問を受け付けられる状態に戻す */
export const CHAT_TIMEOUT_MS = 120_000;
/** 中止してから、モデルの呼び出しが結果（費用）を返すのを待つ上限 */
const CHAT_ABORT_GRACE_MS = 5_000;
export const CHAT_TIMEOUT_MESSAGE =
  '答えが返ってきませんでした。もう一度聞いてください';

export const MODEL_BUSY_MESSAGE =
  '別の質問か返答を読み取っている途中です。終わってから、もう一度送ってください';

/** 読むだけのモデル呼び出しが、いま動いているときに、もう 1 つ始めようとした */
export class ModelBusyError extends Error {
  readonly code = 'busy';
  constructor() {
    super(MODEL_BUSY_MESSAGE);
    this.name = 'ModelBusyError';
  }
}

/**
 * 読むだけのモデル呼び出し（「分身に聞く」と返答の振り分け）は、同時に 1 つだけ。
 * 並べると、どちらも予算の確認を通ってから呼ぶので、予算を超えて使える。待たせずに、後から来たほうを断る
 */
export class ModelLock {
  private busy = false;

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.busy) throw new ModelBusyError();
    this.busy = true;
    try {
      return await fn();
    } finally {
      this.busy = false;
    }
  }
}

/** 今月の予算の残り。尽きていれば、呼ぶ前に断る */
export function remainingBudget(
  home: TwinHome,
  now: Date,
  /** 予算が尽きたときの、本人に見せる文の末尾（「…まで聞けません」など） */
  blockedWhen: string,
): number {
  const limit = home.loadConfig().claude.monthly_budget_usd;
  const remaining = limit - monthSpend(home, now);
  if (remaining <= 0)
    throw new Error(
      `今月の予算（$${limit}）に達しています。設定で上限を変えるまで${blockedWhen}`,
    );
  return remaining;
}

export class ModelCostWriteError extends Error {}

export interface ReadOnlyModelCall {
  home: TwinHome;
  auth: AuthCredentials;
  agent: typeof runAgent;
  onTextDelta?: AgentRunOptions['onTextDelta'];
  now: () => Date;
  prompt: string;
  systemAppend: string;
  /** 予算の残り（remainingBudget の値） */
  remaining: number;
  /** この呼び出しの上限。省くと CHAT_MAX_BUDGET_USD。予算の残りが小さければ、残りまで */
  maxBudgetUsd?: number;
  /** runs.jsonl に残す呼び出しの種類。省くと chat */
  role?: 'chat' | 'priority' | 'panel' | 'profile';
  /** 呼ぶ側の中止（本人が実行を止めた）。中止されたら、モデルの呼び出しも止める */
  signal?: AbortSignal;
}

/**
 * モデルを 1 回呼ぶ。費用は runs.jsonl に残す（今月の使用額に数える）。
 * 時間切れなら timedOut を true にして返す（費用が分かれば記録する）。失敗の文は呼ぶ側が決める
 */
export async function runReadOnlyModel(
  c: ReadOnlyModelCall,
): Promise<{ result: AgentRunResult; timedOut: boolean }> {
  const config = c.home.loadConfig();
  // 道具が無いので作業用のコピーは要らない。空の一時ディレクトリを、cwd として渡すだけ
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-chat-'));
  const abort = new AbortController();
  if (c.signal?.aborted) abort.abort();
  c.signal?.addEventListener('abort', () => abort.abort(), { once: true });
  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
      resolve('timeout');
    }, CHAT_TIMEOUT_MS);
  });
  let result: AgentRunResult = {
    ok: false,
    error: CHAT_TIMEOUT_MESSAGE,
    costUsd: 0,
    turns: 0,
    blocked: [],
  };
  try {
    const running = c.agent({
      prompt: c.prompt,
      systemAppend: c.systemAppend,
      cwd,
      twinHome: c.home.dir,
      auth: c.auth,
      guard: {
        workspace: cwd,
        baseBranch: config.defaults.base_branch,
        readOnly: true,
      },
      noTools: true,
      onTextDelta: c.onTextDelta,
      maxTurns: CHAT_MAX_TURNS,
      model: config.claude.model,
      maxBudgetUsd: Math.min(
        c.maxBudgetUsd ?? CHAT_MAX_BUDGET_USD,
        c.remaining,
      ),
      signal: abort.signal,
      onEvent: () => {},
    });
    const first = await Promise.race([running, timeout]);
    if (first !== 'timeout') result = first;
    else {
      // 中止に応えて返ってくれば、使った費用を記録できる。返ってこなければ待たずに諦める
      const grace = new Promise<undefined>((r) =>
        setTimeout(r, CHAT_ABORT_GRACE_MS, undefined).unref(),
      );
      const settled = await Promise.race([
        running.catch(() => undefined),
        grace,
      ]);
      if (settled) result = { ...settled, ok: false };
    }
  } finally {
    clearTimeout(timer);
    fs.rmSync(cwd, { recursive: true, force: true });
  }

  try {
    c.home.appendJsonl('runs.jsonl', {
      ticket: c.role ?? 'chat',
      role: c.role ?? 'chat',
      ok: result.ok,
      costUsd: result.costUsd,
      turns: result.turns,
      at: c.now().toISOString(),
    } satisfies RunRecord);
  } catch (error) {
    if (c.role !== 'priority') throw error;
    throw new ModelCostWriteError(
      `費用を記録できないため、再起動まで優先度の補完を止めます（${error instanceof Error ? error.message : String(error)}）`,
      { cause: error },
    );
  }
  return { result, timedOut };
}
