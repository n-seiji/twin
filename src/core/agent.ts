import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  query,
  type CanUseTool,
  type HookCallback,
  type SandboxSettings,
} from '@anthropic-ai/claude-agent-sdk';
import type { AuthCredentials } from '../shared/types';
import { buildAgentEnv } from './env';
import {
  createDenialRecorder,
  summarizeInput,
  type BlockedOperation,
  type GuardContext,
  type GuardDecision,
} from './guard';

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
  /** TWIN_HOME。エージェントの env には無いが、シェルから書けないよう、サンドボックスで明示して止める */
  twinHome: string;
  /** gh の認証トークン（本体が `gh auth token` で取る）。サンドボックスの中で gh を使うために渡す */
  ghToken?: string;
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
  blocked: BlockedOperation[];
}

/** 本人の確認が要る操作で止めたとき、AI が繰り返し試さず、本人に伝わる説明を残すように促す */
export function denialMessage(
  d: Extract<GuardDecision, { behavior: 'deny' }>,
): string {
  if (!d.escalation) return d.reason;
  return `${d.reason}

この操作は実行されません。同じ操作や、同じ結果になる別の手段は試さないでください。ここまでにできる作業を終えたら、最後の JSON で outcome を "escalate" にして、escalation に次のことを書いてください。読むのはこの作業を追っていない本人です。
- background: 何をしようとしていたか、なぜその操作が要るのか（平易な日本語で。コマンドは書かない）
- question と options: 本人に決めてほしいことと、選択肢ごとに選んだら何が起きるか
- recommended と recommended_reason: 勧める案とその理由
- look_at: 本人が開くとよいもの（PR など）`;
}

/** パッケージの取得や build が書く、ユーザーのキャッシュ（作業用のコピーの外）。ここに分身の状態は無い */
const CACHE_DIRS = [
  '.npm',
  '.cache',
  '.local/state',
  '.local/share/pnpm',
  'Library/Caches',
  'Library/pnpm',
];

const spellings = (p: string): string[] => {
  try {
    const real = fs.realpathSync(p);
    return real === p ? [p] : [p, real];
  } catch {
    return [p];
  }
};

/**
 * エージェントのシェル（Bash）を動かす OS サンドボックス。書き込みを作業用のコピー、一時ディレクトリ、キャッシュに限り、
 * TWIN_HOME（承認・確認・答えの記録）は明示して書けなくする。ネットワークは絞らない（gh、パッケージの取得に要る）。
 * allowUnsandboxedCommands: false は、サンドボックスの外で動かす道を塞ぐほか、プロジェクトの設定（エージェントが書き換えられる）が
 * 書き込み先を足すのも SDK に無視させる。autoAllowBashIfSandboxed を切るのは、サンドボックスの中のコマンドもガードに通すため。
 * Write や Edit などのファイルの道具はサンドボックスの対象外で、ガード（guard.ts）が作業用のコピーの中に限る
 */
export function sandboxFor(
  workspace: string,
  twinHome: string,
  gitDir?: string,
): SandboxSettings {
  const home = os.homedir();
  return {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    autoAllowBashIfSandboxed: false,
    // gh など Go 製の道具は、証明書の検証に macOS の trustd を使う。これが無いと TLS が全部失敗する。
    // ネットワークはもともと絞っていないので、送り出しの経路が増えるわけではない
    enableWeakerNetworkIsolation: true,
    filesystem: {
      allowWrite: [
        ...new Set(
          [
            workspace,
            ...(gitDir ? [gitDir] : []),
            os.tmpdir(),
            '/tmp',
            '/var/tmp',
            ...CACHE_DIRS.map((d) => path.join(home, d)),
          ].flatMap(spellings),
        ),
      ],
      denyWrite: spellings(twinHome),
    },
  };
}

/** worktree のコミットは、root clone の .git（共通ディレクトリ）に書かれる。作業用のコピーの .git ファイルから辿る */
export function gitCommonDir(workspace: string): string | undefined {
  try {
    const dotGit = path.join(workspace, '.git');
    if (fs.statSync(dotGit).isDirectory()) return dotGit;
    const gitdir = /^gitdir:\s*(.+)$/m.exec(
      fs.readFileSync(dotGit, 'utf8'),
    )?.[1];
    if (!gitdir) return undefined;
    const dir = path.resolve(workspace, gitdir.trim());
    const common = fs.readFileSync(path.join(dir, 'commondir'), 'utf8').trim();
    return fs.realpathSync(path.resolve(dir, common));
  } catch {
    return undefined;
  }
}

/** サンドボックスを使えないときに、サンドボックスの外で動かさず、止めた理由を日本語で返す */
function sandboxUnavailable(m: {
  startup_failure_reason?: string;
  errors?: string[];
}): string | undefined {
  if (m.startup_failure_reason !== 'sandbox_required_unavailable')
    return undefined;
  return `エージェントのシェルを閉じ込めるサンドボックスを使えないため、動かしていません（${(m.errors ?? []).join(' / ') || '依存が足りないか、この環境が対応していません'}）`;
}

export async function runAgent(o: AgentRunOptions): Promise<AgentRunResult> {
  const { check, blocked } = createDenialRecorder(o.guard, (tool, input, d) =>
    o.onEvent({
      kind: 'denied',
      text: `${summarizeInput(tool, input)} → ${d.reason}`,
    }),
  );

  const canUseTool: CanUseTool = async (tool, input, options) => {
    const d = check(tool, input, options.toolUseID);
    return d.behavior === 'allow'
      ? { behavior: 'allow', updatedInput: input }
      : { behavior: 'deny', message: denialMessage(d) };
  };

  const preToolUse: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    const d = check(
      input.tool_name,
      (input.tool_input ?? {}) as Record<string, unknown>,
      input.tool_use_id,
    );
    if (d.behavior === 'allow') return {};
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: denialMessage(d),
      },
    };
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
        env: buildAgentEnv(o.auth, process.env, { ghToken: o.ghToken }),
        model: o.model,
        maxTurns: o.maxTurns,
        maxBudgetUsd: o.maxBudgetUsd,
        permissionMode: 'default',
        sandbox: sandboxFor(o.cwd, o.twinHome, gitCommonDir(o.cwd)),
        canUseTool,
        hooks: { PreToolUse: [{ hooks: [preToolUse] }] },
        settingSources: ['user', 'project', 'local'],
        systemPrompt: {
          type: 'preset',
          preset: 'claude_code',
          append: o.systemAppend,
        },
        outputFormat: { type: 'json_schema', schema: o.schema },
      },
    });
    for await (const m of q) {
      if (m.type === 'assistant') {
        for (const block of m.message.content) {
          if (block.type === 'text' && block.text.trim())
            o.onEvent({ kind: 'text', text: block.text.trim() });
          if (block.type === 'tool_use')
            o.onEvent({
              kind: 'tool',
              text: summarizeInput(
                block.name,
                block.input as Record<string, unknown>,
              ),
            });
        }
      }
      if (m.type === 'result') {
        costUsd = m.total_cost_usd ?? 0;
        turns = m.num_turns ?? 0;
        if (m.subtype === 'success' && !m.is_error) {
          return {
            ok: true,
            output: m.structured_output ?? tryParse(m.result),
            costUsd,
            turns,
            blocked,
          };
        }
        return {
          ok: false,
          error:
            m.subtype === 'success'
              ? m.result
              : (sandboxUnavailable(m) ?? m.subtype),
          costUsd,
          turns,
          blocked,
        };
      }
    }
    return {
      ok: false,
      error: '結果が返らないまま終了しました',
      costUsd,
      turns,
      blocked,
    };
  } catch (error) {
    return {
      ok: false,
      error: o.signal.aborted
        ? '中止しました'
        : error instanceof Error
          ? error.message
          : String(error),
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
