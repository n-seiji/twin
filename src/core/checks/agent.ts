import os from 'node:os';
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { AuthCredentials, CheckResult } from '../../shared/types';
import { agentErrorText } from '../agent-error';
import { claudeBinaryPath } from '../claude-auth';
import { buildAgentEnv } from '../env';

const TITLE = 'Agent SDK が動くか';

/**
 * 確かめること 1: Electron の utility プロセスから Agent SDK を動かせるか。
 * ツールを使わない 1 ターンだけの問い合わせをして、返事と認証の出どころを見る。
 */
export async function checkAgent(
  auth: AuthCredentials,
  timeoutMs = 120_000,
): Promise<CheckResult> {
  if (auth.mode === 'apiKey' && !auth.apiKey) {
    return {
      id: 'agent',
      title: TITLE,
      status: 'skipped',
      summary:
        'API キーが未設定です。設定画面で入力するか、サブスクリプションに切り替えてください',
    };
  }

  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), timeoutMs);
  const details: Record<string, unknown> = { mode: auth.mode };
  try {
    const q = query({
      prompt: 'Reply with exactly the two letters OK and nothing else.',
      options: {
        abortController,
        pathToClaudeCodeExecutable: claudeBinaryPath(),
        cwd: os.tmpdir(),
        env: buildAgentEnv(auth),
        maxTurns: 1,
        allowedTools: [],
        // ユーザーやプロジェクトの設定を読み込まない（試作の結果を環境に左右させない）
        settingSources: [],
      },
    });
    for await (const message of q) {
      if (message.type === 'system' && message.subtype === 'init') {
        details.apiKeySource = message.apiKeySource;
        details.claudeCodeVersion = message.claude_code_version;
        details.model = message.model;
      }
      if (message.type === 'result') {
        details.costUsd = message.total_cost_usd;
        details.durationMs = message.duration_ms;
        if (message.subtype === 'success' && !message.is_error) {
          details.reply = message.result;
          return {
            id: 'agent',
            title: TITLE,
            status: 'ok',
            summary: `返事: ${message.result.trim()}（認証: ${describeSource(details.apiKeySource)}）`,
            details,
          };
        }
        const errorText =
          message.subtype === 'success' ? message.result : message.subtype;
        return {
          id: 'agent',
          title: TITLE,
          status: 'fail',
          summary: `エラー: ${agentErrorText(errorText)}`,
          details,
        };
      }
    }
    return {
      id: 'agent',
      title: TITLE,
      status: 'fail',
      summary: '結果が返らないまま終了しました',
      details,
    };
  } catch (error) {
    const aborted = abortController.signal.aborted;
    return {
      id: 'agent',
      title: TITLE,
      status: 'fail',
      summary: aborted
        ? `${timeoutMs / 1000} 秒以内に返事がありませんでした`
        : `起動に失敗: ${errorMessage(error)}`,
      details,
    };
  } finally {
    clearTimeout(timer);
  }
}

function describeSource(source: unknown): string {
  if (source === 'ANTHROPIC_API_KEY') return 'API キー';
  if (source === 'none') return 'サブスクリプション（OAuth）';
  return String(source ?? '不明');
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
