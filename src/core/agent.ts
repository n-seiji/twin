import { query, type CanUseTool, type HookCallback } from '@anthropic-ai/claude-agent-sdk';
import type { AuthCredentials } from '../shared/types';
import { buildAgentEnv } from './env';
import { decide, type EscalationKind, type GuardContext } from './guard';

/**
 * Agent Runner（仕様書 9 章）。Claude Agent SDK で 1 回分のエージェントを動かす。
 *
 * - 道具の使い方はガード（guard.ts）で決める。canUseTool と PreToolUse フックの両方に掛けるので、
 *   プロジェクトの設定で事前に許可された道具でも、止めるべき操作は止まる
 * - Claude Code の設定（ユーザー・プロジェクト）を読み込むので、本人が Claude Code でつないだ MCP や
 *   リポジトリの CLAUDE.md、Entire のフックがそのまま効く
 * - 最後の出力は JSON スキーマで受け取る
 */

export interface AgentEvent {
  kind: 'text' | 'tool' | 'denied' | 'info';
  text: string;
}

export interface AgentRunOptions {
  prompt: string;
  systemAppend: string;
  cwd: string;
  auth: AuthCredentials;
  guard: GuardContext;
  schema: Record<string, unknown>;
  maxTurns: number;
  model?: string;
  /** 予算の残り（この実行で使ってよい上限） */
  maxBudgetUsd?: number;
  signal: AbortSignal;
  onEvent: (event: AgentEvent) => void;
}

export interface AgentRunResult {
  ok: boolean;
  output?: unknown;
  error?: string;
  costUsd: number;
  turns: number;
  /** ガードで止めたうち、本人の確認が要る操作 */
  blocked: { kind: EscalationKind; reason: string; command: string }[];
}

function summarizeInput(tool: string, input: Record<string, unknown>): string {
  const v = input.command ?? input.file_path ?? input.pattern ?? input.url ?? input.query ?? input.description ?? '';
  return `${tool} ${String(v).slice(0, 200)}`.trim();
}

export async function runAgent(o: AgentRunOptions): Promise<AgentRunResult> {
  const blocked: AgentRunResult['blocked'] = [];

  const check = (tool: string, input: Record<string, unknown>) => {
    const d = decide(tool, input, o.guard);
    if (d.behavior === 'deny') {
      o.onEvent({ kind: 'denied', text: `${summarizeInput(tool, input)} → ${d.reason}` });
      if (d.escalation) blocked.push({ kind: d.escalation, reason: d.reason, command: summarizeInput(tool, input) });
    }
    return d;
  };

  const canUseTool: CanUseTool = async (tool, input) => {
    const d = check(tool, input);
    return d.behavior === 'allow' ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: d.reason };
  };

  const preToolUse: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    const d = decide(input.tool_name, (input.tool_input ?? {}) as Record<string, unknown>, o.guard);
    if (d.behavior === 'allow') return {};
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: d.reason } };
  };

  const abortController = new AbortController();
  const onAbort = () => abortController.abort();
  o.signal.addEventListener('abort', onAbort);

  let costUsd = 0;
  let turns = 0;
  try {
    const q = query({
      prompt: o.prompt,
      options: {
        abortController,
        cwd: o.cwd,
        env: buildAgentEnv(o.auth),
        model: o.model,
        maxTurns: o.maxTurns,
        maxBudgetUsd: o.maxBudgetUsd,
        permissionMode: 'default',
        canUseTool,
        hooks: { PreToolUse: [{ hooks: [preToolUse] }] },
        settingSources: ['user', 'project', 'local'],
        systemPrompt: { type: 'preset', preset: 'claude_code', append: o.systemAppend },
        outputFormat: { type: 'json_schema', schema: o.schema },
      },
    });
    for await (const m of q) {
      if (m.type === 'assistant') {
        for (const block of m.message.content) {
          if (block.type === 'text' && block.text.trim()) o.onEvent({ kind: 'text', text: block.text.trim() });
          if (block.type === 'tool_use') o.onEvent({ kind: 'tool', text: summarizeInput(block.name, block.input as Record<string, unknown>) });
        }
      }
      if (m.type === 'result') {
        costUsd = m.total_cost_usd ?? 0;
        turns = m.num_turns ?? 0;
        if (m.subtype === 'success' && !m.is_error) {
          return { ok: true, output: m.structured_output ?? tryParse(m.result), costUsd, turns, blocked };
        }
        return { ok: false, error: m.subtype === 'success' ? m.result : m.subtype, costUsd, turns, blocked };
      }
    }
    return { ok: false, error: '結果が返らないまま終了しました', costUsd, turns, blocked };
  } catch (error) {
    return {
      ok: false,
      error: o.signal.aborted ? '中止しました' : error instanceof Error ? error.message : String(error),
      costUsd,
      turns,
      blocked,
    };
  } finally {
    o.signal.removeEventListener('abort', onAbort);
  }
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
