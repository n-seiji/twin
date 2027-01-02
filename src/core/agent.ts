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
import { redact } from './redact';
import { claudeBinaryPath } from './claude-auth';
import { agentTmpDir, buildAgentEnv } from './env';
import { pnpmLockPaths } from './sandboxed-command';
import {
  createDenialRecorder,
  OWNER_CREDENTIAL_PATHS,
  summarizeInput,
  type BlockedOperation,
  type GrantGate,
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
  /** コミットに要る git の場所（無ければ git には書けない） */
  git?: GitWriteAccess;
  /** gh の認証トークン（本体が `gh auth token` で取る）。サンドボックスの中で gh を使うために渡す */
  ghToken?: string;
  /** ghToken が分身用の GitHub App のもの。本人の資格情報（SSH 鍵、キーチェーン、gh の設定）には届かないようにする */
  appIdentity?: boolean;
  auth: AuthCredentials;
  guard: GuardContext;
  /** 本人が許可した呼び出し（仕様書 9.3.1）。ステージのリードの実行だけに渡す。レビュアーなどには渡さない */
  grants?: GrantGate;
  /** 最後の出力の JSON スキーマ。無ければ文章のまま受け取る（result.text） */
  schema?: Record<string, unknown>;
  /**
   * 道具をすべて無効にして、質問に文章で答えさせるだけにする（「分身に聞く」）。
   * 組み込みの道具（tools: []）に加えて、本人が Claude Code でつないだ MCP サーバー（strictMcpConfig）と、
   * ユーザー・プロジェクトの設定（フック、CLAUDE.md、許可の事前設定）も読み込まない（settingSources: []）。
   * systemAppend は、Claude Code の既定のシステムプロンプトに足さず、そのままシステムプロンプトにする
   */
  noTools?: boolean;
  /** null は新しい応答の開始。再試行で前の応答の末尾をつながないため。 */
  onTextDelta?: (text: string | null) => void;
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
  /** 成功したときの最後の文章（schema が無いときの答え） */
  text?: string;
  error?: string;
  errorDetail?: string;
  costUsd: number;
  turns: number;
  /** ガードで止めたうち、本人の確認が要る操作 */
  blocked: BlockedOperation[];
}

/** 本人の確認が要る操作で止めたとき、AI が繰り返し試さず、本人に伝わる説明を残すように促す */
export function denialMessage(
  d: Extract<GuardDecision, { behavior: 'deny' }>,
  /** 止めた操作の番号（blocked_actions の ref に書いてもらう） */
  n?: number,
): string {
  if (!d.escalation) return d.reason;
  return `${d.reason}

この操作は実行されていません。
- どんな形でも再試行しないでください（コマンドの言い換えや引数の変更も含む）
- 同じ宛先に届くことや同じデータを送ることを、別の道具やコマンドでしないでください
- この操作が要らない部分の作業は続けてください
- 最後の JSON の blocked_actions に、この操作を 1 件書いてください${n ? `（ref は ${n}）` : ''}。purpose: 何を果たしたかったか（平易な日本語で 1 文。コマンドは書かない）、needed: この段階の成果がこの操作に今も頼っているか、without: 操作なしで進めると何が起きるか
- 成果がこの操作に頼っていて続けられないときは、できる作業を終えて outcome を "escalate" にし、escalation に書く。読むのはこの作業を追っていない本人です
  - background: 何をしようとしていたか、なぜその操作が要るのか（平易な日本語で。コマンドは書かない）
  - question と options: 本人に決めてほしいことと、選択肢ごとに選んだら何が起きるか
  - recommended と recommended_reason: 勧める案とその理由
  - look_at: 本人が開くとよいもの（PR など）`;
}

const spellings = (p: string): string[] => {
  try {
    const real = fs.realpathSync(p);
    return real === p ? [p] : [p, real];
  } catch {
    return [p];
  }
};

/** コミットに要る git の場所。本体が、ghq の root clone と worktree の名前から決めたもの（作業用のコピーの .git からは辿らない） */
export interface GitWriteAccess {
  /** root clone の .git */
  commonDir: string;
  /** `<commonDir>/worktrees/<名前>` */
  gitDir: string;
  /** チケットの作業ブランチ */
  branch: string;
  baseBranch: string;
}

/**
 * git の許可と禁止。root clone の .git は、本体が信用する設定（config、hooks）と参照（ベースブランチ、origin/*）を持つ。
 * エージェントが書けると、本体が作業用のコピーで動かす git が、置かれた設定のプログラムを動かしてしまう。
 * linked worktree のコミットに要る分だけを許す: オブジェクト、作業ブランチの参照とそのロックと reflog、worktree 自身のディレクトリ。
 * packed-refs は書かせない（ベースブランチの参照が packed のとき、書き換えで動かせる）。そのロックだけは、コミットが一度作るので許す
 */
function gitPaths(g: GitWriteAccess): { allow: string[]; deny: string[] } {
  const c = g.commonDir;
  const worktree = g.gitDir;
  const base = path.join(c, 'refs/heads', g.baseBranch);
  return {
    allow: [
      path.join(c, 'objects'),
      path.join(c, 'refs/heads', g.branch),
      `${path.join(c, 'refs/heads', g.branch)}.lock`,
      path.join(c, 'logs/refs/heads', g.branch),
      path.join(c, 'packed-refs.lock'),
      worktree,
    ],
    // 許可の中にあるもの（objects/info、worktree の commondir と gitdir）と、許可の外でも明示しておくもの
    deny: [
      path.join(c, 'config'),
      path.join(c, 'config.worktree'),
      path.join(c, 'hooks'),
      path.join(c, 'info'),
      path.join(c, 'HEAD'),
      path.join(c, 'packed-refs'),
      path.join(c, 'refs/remotes'),
      base,
      `${base}.lock`,
      path.join(c, 'objects/info'),
      path.join(worktree, 'commondir'),
      path.join(worktree, 'gitdir'),
      path.join(worktree, 'config.worktree'),
    ],
  };
}

/**
 * エージェントのシェル（Bash）を動かす OS サンドボックス。書き込みを作業用のコピー、一時ディレクトリ、git のコミットに要る分に限り、
 * TWIN_HOME（承認・確認・答えの記録）は明示して書けなくする。共有のキャッシュ（~/.npm、~/Library/Caches など）にも書かせない
 * （環境変数で、実行ごとの一時ディレクトリに向ける。env.ts）。許可するホストの一覧は設けない（gh、パッケージの取得に要る）。
 * allowUnsandboxedCommands: false は、サンドボックスの外で動かす道を塞ぐほか、プロジェクトの設定（エージェントが書き換えられる）が
 * 書き込み先を足すのも SDK に無視させる。autoAllowBashIfSandboxed を切るのは、サンドボックスの中のコマンドもガードに通すため。
 * Write や Edit などのファイルの道具はサンドボックスの対象外で、ガード（guard.ts）が作業用のコピーの中に限る
 */
export function sandboxFor(
  workspace: string,
  twinHome: string,
  /** この実行だけのディレクトリ（TMPDIR、パッケージのキャッシュ、gh の設定）。共有の一時ディレクトリは許さない */
  runDir: string,
  git?: GitWriteAccess,
): SandboxSettings {
  const paths = git ? gitPaths(git) : { allow: [], deny: [] };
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
            ...paths.allow,
            runDir,
            ...pnpmLockPaths(process.getuid?.() ?? 0),
          ].flatMap(spellings),
        ),
      ],
      // 承認の記録とデバッグポートの番号が TWIN_HOME にある。エージェントには読ませない
      denyRead: [
        ...new Set([twinHome, ...OWNER_CREDENTIAL_PATHS].flatMap(spellings)),
      ],
      // 作業用のコピーの .git ファイルは、git の行き先を決める。許可の中（作業用のコピー）でも書けなくする
      denyWrite: [
        ...new Set(
          [twinHome, path.join(workspace, '.git'), ...paths.deny].flatMap(
            spellings,
          ),
        ),
      ],
    },
  };
}

export const sdkFailure = (
  m: {
    subtype: string;
    startup_failure_reason?: string;
    errors?: readonly unknown[];
  },
  secrets: string[] = [],
): Pick<AgentRunResult, 'error' | 'errorDetail'> => {
  const messages = Array.isArray(m.errors)
    ? m.errors.filter((e): e is string => typeof e === 'string' && !!e.trim())
    : [];
  // 秘密が複数の要素に分かれて届いても伏せられるよう、つないでから伏せ、そのあとで切る
  const detail = [
    ...redact(messages.join('\n'), secrets).replace(/\s+/g, ' ').trim(),
  ]
    .slice(0, 200)
    .join('');
  if (m.startup_failure_reason === 'sandbox_required_unavailable')
    return {
      error: `エージェントのシェルを閉じ込めるサンドボックスを使えないため、動かしていません（${detail || '依存が足りないか、この環境が対応していません'}）`,
    };
  return { error: m.subtype, errorDetail: detail || undefined };
};

export async function runAgent(o: AgentRunOptions): Promise<AgentRunResult> {
  const { check, blocked, numberOf } = createDenialRecorder(
    { ...o.guard, twinHome: o.twinHome },
    (tool, input, d) =>
      o.onEvent({
        kind: 'denied',
        text: `${summarizeInput(tool, input)} → ${d.reason}`,
      }),
    o.grants,
  );

  const NO_TOOLS_MESSAGE = 'この呼び出しでは、どの道具も使えません';

  const canUseTool: CanUseTool = async (tool, input, options) => {
    // tools: [] で道具は渡していない。それでも呼ばれたら、ガードに聞かず断る（二重の備え）
    if (o.noTools) return { behavior: 'deny', message: NO_TOOLS_MESSAGE };
    const d = check(tool, input, options.toolUseID);
    return d.behavior === 'allow'
      ? { behavior: 'allow', updatedInput: input }
      : {
          behavior: 'deny',
          message: denialMessage(d, numberOf(options.toolUseID)),
        };
  };

  const preToolUse: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    if (o.noTools)
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: NO_TOOLS_MESSAGE,
        },
      };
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
        permissionDecisionReason: denialMessage(d, numberOf(input.tool_use_id)),
      },
    };
  };

  // この実行だけのキャッシュ、gh の設定の置き場。共有の場所に書かせないため（終わったら消す）
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-run-'));
  fs.mkdirSync(agentTmpDir(runDir));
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
        pathToClaudeCodeExecutable: claudeBinaryPath(),
        cwd: o.cwd,
        env: buildAgentEnv(o.auth, process.env, {
          ghToken: o.ghToken,
          runDir,
          appIdentity: o.appIdentity,
        }),
        model: o.model,
        maxTurns: o.maxTurns,
        maxBudgetUsd: o.maxBudgetUsd,
        permissionMode: 'default',
        sandbox: sandboxFor(o.cwd, o.twinHome, runDir, o.git),
        canUseTool,
        hooks: { PreToolUse: [{ hooks: [preToolUse] }] },
        ...(o.noTools
          ? {
              ...(o.onTextDelta ? { includePartialMessages: true } : {}),
              tools: [],
              strictMcpConfig: true,
              settingSources: [],
              persistSession: false,
              systemPrompt: o.systemAppend,
            }
          : {
              settingSources: ['user', 'project', 'local'],
              systemPrompt: {
                type: 'preset',
                preset: 'claude_code',
                append: o.systemAppend,
              },
            }),
        ...(o.schema
          ? { outputFormat: { type: 'json_schema', schema: o.schema } }
          : {}),
      },
    });
    for await (const m of q) {
      if (
        o.noTools &&
        m.type === 'stream_event' &&
        m.parent_tool_use_id === null &&
        !abortController.signal.aborted
      ) {
        if (m.event.type === 'message_start') o.onTextDelta?.(null);
        else if (
          m.event.type === 'content_block_delta' &&
          m.event.delta.type === 'text_delta'
        )
          o.onTextDelta?.(m.event.delta.text);
      }
      // 道具なしの呼び出しで、セッションが道具か MCP サーバーを持っていたら、答えを使わずに止める（二重の備え）
      if (o.noTools && m.type === 'system' && m.subtype === 'init') {
        const loaded = [
          ...m.tools,
          ...m.mcp_servers.map((s) => `mcp:${s.name}`),
        ];
        if (loaded.length) {
          abortController.abort();
          return {
            ok: false,
            error: `道具を渡さない呼び出しで、道具が有効になっていたため、答えを使いません（${loaded.slice(0, 5).join(', ')}）`,
            costUsd,
            turns,
            blocked,
          };
        }
      }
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
            text: m.result,
            costUsd,
            turns,
            blocked,
          };
        }
        return {
          ok: false,
          ...(m.subtype === 'success'
            ? { error: m.result }
            : sdkFailure(m, [o.auth.apiKey ?? '', o.ghToken ?? ''])),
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
    fs.rmSync(runDir, { recursive: true, force: true });
  }
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
