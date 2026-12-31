import { parseEscalation } from '../shared/escalation';
import { execFile } from 'node:child_process';
import {
  DEFAULT_DEFINITIONS,
  findKind,
  kindName,
  reportsOnly,
  type Definitions,
} from '../shared/definitions';
import {
  STAGE_LABEL,
  type AuthCredentials,
  type RunEvent,
  type RunStatus,
  type Stage,
  type Ticket,
  type TicketComment,
} from '../shared/types';
import {
  mintAgentToken,
  type MintOptions,
  type AgentToken,
} from './agent-identity';
import {
  runAgent,
  type AgentEvent,
  type AgentRunOptions,
  type AgentRunResult,
} from './agent';
import {
  branchName,
  hasStageLabel,
  KIND_LABEL_PREFIX,
  nextStage,
  routeFor,
  routesOf,
  skippedStages,
  ticketId,
  widenKind,
  type TicketRef,
  NOT_OWNER_ISSUE,
} from './domain';
import { augmentedPath } from './env';
import {
  blockedDetails,
  blockedEscalation,
  disagreementEscalation,
  investigationWidenEscalation,
  maxTurnsEscalation,
  noRouteEscalation,
  REPORT_ONLY_LABEL,
  REVIEW_GAP_REPORT_LABEL,
  WIDEN_LABEL,
  requestCapEscalation,
  reviewGapEscalation,
  reviewerEscalation,
  SPEC_APPROVE_LABEL,
  SPEC_STOP_LABEL,
  specApprovalEscalation,
  uncertainEscalation,
  wontdoEscalation,
} from './escalation-fallbacks';
import type { TwinHome } from './home';
import {
  runSandboxedScript,
  runSandboxedScripts,
  SandboxUnavailableError,
  type SandboxSpawn,
} from './sandboxed-command';
import {
  triageSchema,
  decisionComment,
  escalationComment,
  isEscalation,
  isReviewOutput,
  isStageOutput,
  isTriageOutput,
  parseScope,
  reviewComment,
  reviewSchema,
  reviewerPrompt,
  routeComment,
  sanitizeEscalation,
  stageComment,
  stagePrompt,
  stageSchema,
  systemAppend,
  triageComment,
  triagePrompt,
  type Escalation,
  type Scope,
  type StageOutput,
} from './prompts';
import {
  landPullRequest,
  landingAnswer,
  recordMergeIfMissed,
  type AnswerRecord,
  type ApprovalRecord,
  type ConsultationRecord,
  type LandingResult,
  type VerifiedRecord,
} from './landing';
import { chosenOption, isOwnerReply } from './chosen-option';
import { similarFeedback, type FeedbackRow } from './feedback';
import { reflectFeedback } from './profile-feedback';
import {
  approvedSpec,
  collationTable,
  parseAcceptance,
  parseSpec,
  specOverLimit,
  readCollation,
  unmetCriteria,
} from './spec';
import { KeyedLock, LockAbortedError } from './keyed-lock';
import type { ConflictRecord, UnpushedRecord } from './merge-carryover';
import { checkReviewBase, dirtyEscalation } from './workspace-checks';
import { sanitizeLine, sanitizeProse } from './public-text';
import { parseReviewGroups, saveReviewGroups } from './review-groups';
import { readStops, recordConsumed } from './ticket-answered';
import { recordTwinPriority } from './ticket-priority';
import { parseTicketSummary, saveTicketSummary } from './ticket-summary';
import { ghCli, type GhApi, type Tracker } from './tracker';
import {
  ensurePullRequestWithRetry,
  prClosedEscalation,
  refreshPullText,
  parsePullProposal,
  plainGitHubError,
  prFailedEscalation,
  prRetryRequested,
  pullCreators,
  type PullProposal,
} from './pull-request';
import { redact } from './redact';
import { operationLabel, storedOperations } from './operation-summary';
import { attachReports, parseBlockedReports } from './blocked-decision';
import {
  MAX_REQUESTED_CONSULTATIONS,
  classifyRequests,
  droppedRequestText,
  earlierRequests,
  parsePermissionRequests,
  requestBudget,
} from './permission-requests';
import {
  DENIALS_FILE,
  GrantSession,
  PERMIT_OPTION_NUMBER,
  deniedCallsFor,
  canonicalJson,
  expireGrants,
  grantNote,
  grantOnlyComment,
  sha256Hex,
  type DeniedCall,
  type DenialRecord,
} from './grants';
import { panelApplies, refineEscalation } from './panel';
import { PERMIT_OPTION_TEXT } from '../shared/permit';
import { WRITE as WRITE_LABEL } from '../shared/reply-policy';
import {
  githubWorkflowReader,
  loadWorkflow,
  renderTemplate,
  type Workflow,
} from './workflow';
import {
  execTool,
  gitsFor,
  type Exec,
  type Gits,
  type Workspaces,
} from './workspace';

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
  /** git と gh を呼ぶ（報告だけの種類の後の確認、レビューと着地の前の確認）。テスト用に差し替えられる */
  exec?: Exec;
  /** テスト用に差し替えられる、分身用の GitHub App のトークンの発行 */
  mintAgentToken?: (
    o: Omit<MintOptions, 'fetch' | 'now'>,
  ) => Promise<AgentToken>;
  /** テスト用に差し替えられる、分身用の GitHub App のトークンで GitHub を呼ぶ関数（既定は GH_TOKEN を渡した gh） */
  ghFor?: (token: string) => GhApi;
  /** 種類の定義（definitions.yaml）。実行の途中で書き換えられても、この実行は開始時のものを使う。省くと既定 */
  definitions?: Definitions;
  /** テスト用に差し替えられる、サンドボックス越しにコマンド（before_run と merge.verify）を起動する関数 */
  sandboxSpawn?: SandboxSpawn;
  /** テスト用に差し替えられる待ち（ready にしたあとの CI を待つ間など） */
  sleep?: (ms: number) => Promise<void>;
  /** いまの時刻（ms）。持ち越しの期限の判定に使う。テストで差し替える */
  now?: () => number;
  /** 同じ repo の共有クローンへの git 操作とマージを、並んだ実行の間で 1 つずつにする鍵。省くと、この実行だけの鍵 */
  locks?: KeyedLock;
}

/** runs.jsonl の 1 行。費用を数える monthSpend が読むのは at と costUsd だけ */
export type RunRecord = {
  ticket: string;
  ok: boolean;
  costUsd: number;
  turns: number;
  at: string;
} & (
  | { stage: Stage; role: 'lead' | 'reviewer' | 'triage' }
  /** 「分身に聞く」の質問、優先度の補完（4.8）、相談の前の検討（11.4）。チケットの実行ではないので、段階が無い */
  | { stage?: undefined; role: 'chat' | 'priority' | 'panel' | 'profile' }
);

const MAX_STEPS = 14;
/** 振り分けは種類を決めるだけなので、短く切り上げる */
const TRIAGE_MAX_TURNS = 8;
const TRIAGE_MAX_BUDGET_USD = 1;

/** 今月使った費用 */
export function monthSpend(home: TwinHome, now = new Date()): number {
  const month = now.toISOString().slice(0, 7);
  return home
    .readJsonl<{ at?: unknown; costUsd?: unknown }>('runs.jsonl')
    .reduce((sum, r) => {
      if (typeof r?.at !== 'string' || !r.at.startsWith(month)) return sum;
      const raw = r.costUsd;
      if (typeof raw !== 'number' && typeof raw !== 'string') return sum;
      const cost = Number(raw);
      return Number.isFinite(cost) && cost >= 0 ? sum + cost : sum;
    }, 0);
}

function runHook(
  script: string,
  cwd: string,
  env: Record<string, string> = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'bash',
      ['-lc', script],
      {
        cwd,
        env: { ...process.env, PATH: augmentedPath(process.env.PATH), ...env },
        timeout: 15 * 60_000,
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) =>
        error
          ? reject(
              // merge.verify の失敗は、テストの結果が stdout に出るので、両方を残す
              new Error(
                [stdout.trim(), (stderr || error.message).trim()]
                  .filter(Boolean)
                  .join('\n'),
              ),
            )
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

/**
 * 前回の実行が、ステージのコメントを書いたあとで落ちたか。落ちていれば、リードをやり直さず続きから進める。
 * 次のすべてを満たすとき、そのステージのコメントを返す:
 * - 本人（owner）が書いた分身のコメントのうち、最後のステージの印が、今のステージのもので outcome=advance
 * - それより後に、本人の返信、エスカレーション、このゲートの承認でないレビューのコメントが無い
 * 別のステージの印が後にあれば、最後のステージの印が今のステージでなくなるので、戻された後は当てはまらない。
 * approved: 承認のレビューまで済んでいる（ゲートのレビュアーも動かさない）
 */
export function resumableStage(
  comments: TicketComment[],
  stage: Stage,
  owner: string,
): { approved: boolean } | undefined {
  const at = comments.findLastIndex(
    (c) => c.author === owner && c.marker?.kind === 'stage',
  );
  const last = comments[at];
  if (
    !last ||
    last.marker?.attrs.stage !== stage ||
    last.marker.attrs.outcome !== 'advance'
  )
    return undefined;
  const after = comments.slice(at + 1);
  const gateReviews = after.filter(
    (c) =>
      c.author === owner &&
      c.marker?.kind === 'review' &&
      c.marker.attrs.gate === stage,
  );
  if (
    after.some(
      (c) => isOwnerReply(c, owner) || c.marker?.kind === 'escalation',
    ) ||
    gateReviews.some((c) => c.marker?.attrs.verdict !== 'approve')
  )
    return undefined;
  return { approved: gateReviews.length > 0 };
}

/** ① か振り分けのコメントから、ゴールと最小の変更を読み戻す（最新のもの）。① は振り分けより後なので、洗練されていればそちらが勝つ */
function scopeFrom(
  comments: TicketComment[],
  owner: string,
): Scope | undefined {
  for (const c of [...comments].reverse()) {
    if (
      c.author === owner &&
      ((c.marker?.kind === 'stage' && c.marker.attrs.stage === 'problem') ||
        c.marker?.kind === 'triage')
    ) {
      const scope = parseScope(c.body);
      if (scope) return scope;
    }
  }
  return undefined;
}

/** back_to が無いときの戻り先。実装は ② へ、レビューは ④ へ。② が手順に無ければ手順の 1 つ前（種類を広げない） */
function defaultBack(stage: Stage, route: Stage[]): Stage {
  if (stage === 'review') return 'implementation';
  if (route.includes('solutions')) return 'solutions';
  return route[Math.max(route.indexOf(stage) - 1, 0)] as Stage;
}

/**
 * 1 回の実行。許可（仕様書 9.3.1）は、答えが始めたこの実行だけのものなので、実行がどう終わっても、使わなかった分は失効させる
 */
export async function runTicket(
  ref: TicketRef,
  deps: OrchestratorDeps,
): Promise<RunStatus> {
  // repo の着地の順番（land:<repo>）。コンフリクトを直しに戻った実行は、実行が終わるまで持ち続ける。
  // どの終わり方（マージ、本人に聞く、失敗、中止、例外）でも、ここで必ず手放す
  const lane: Lane = {};
  try {
    return await runTicketOnce(ref, deps, lane);
  } catch (error) {
    if (deps.signal.aborted && error === deps.signal.reason) return 'canceled';
    throw error;
  } finally {
    lane.release?.();
    try {
      expireGrants(deps.home, ticketId(ref), 'run_ended', (text) =>
        deps.home.appendJsonl(
          `logs/${new Date().toISOString().slice(0, 10)}.jsonl`,
          {
            ticket: ticketId(ref),
            event: 'info',
            text,
            at: new Date().toISOString(),
          },
        ),
      );
    } catch {
      // 失効を残せなくても、実行の結果は変えない（次に開くときに、答えの検証と渡した印で失効する）
    }
  }
}

/** この実行が持っている repo の着地の順番（持っていなければ release が無い） */
interface Lane {
  release?: () => void;
}

async function runTicketOnce(
  ref: TicketRef,
  deps: OrchestratorDeps,
  lane: Lane,
): Promise<RunStatus> {
  const { workspaces, home, signal } = deps;
  const config = home.loadConfig();
  const locks = deps.locks ?? new KeyedLock();
  const agent = deps.agent ?? runAgent;
  const { kinds, priority } = deps.definitions ?? DEFAULT_DEFINITIONS;
  // 種類はこの実行の開始時の定義で読む。途中で definitions.yaml が書き換わっても、ラベルから読む種類が途中で変わらないように
  const tracker = deps.tracker.withKinds(kinds, signal);
  // 投稿済みの処理の残りと、許可を使った記録だけは停止後も書く。秘密の値は直前のものを引き継ぐ。
  const finishWrites = () => tracker.withKinds(kinds);
  const exec = deps.exec ?? execTool;
  // エージェントが書いたコードを動かすコマンド。使えないときは失敗させ、サンドボックスの外では動かさない
  const sandboxed = (
    script: string,
    cwd: string,
    env?: Record<string, string>,
  ) =>
    runSandboxedScript(script, cwd, {
      twinHome: home.dir,
      env,
      spawn: deps.sandboxSpawn,
      signal,
    });
  // 取れなければ渡さない（gh にログインしていない環境では、もともと gh は使えない）
  const ownerToken = await exec('gh', ['auth', 'token'], {})
    .then((out) => out.trim() || undefined)
    .catch(() => undefined);
  // 画面にも、ログにも、Issue のコメントにも出さない値。実行のたびに登録し直す
  const secrets = [ownerToken, deps.auth.apiKey].filter((v): v is string =>
    Boolean(v),
  );
  tracker.setSecrets(secrets);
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
  /** text は本人が読む文。パスなど、後で調べるときだけ要る値は extra にしてログのファイルにだけ残す */
  const log = (
    kind: RunEvent['kind'],
    rawText: string,
    extra?: Record<string, string>,
  ) => {
    // エージェントは .env や gh の出力を読むので、画面にもログにも出す前に秘密を伏せる（ここが記録の出入口）
    const text = redact(rawText, secrets);
    emit(kind, text);
    home.appendJsonl(`logs/${new Date().toISOString().slice(0, 10)}.jsonl`, {
      ticket: id,
      stage: ticket?.stage,
      event: kind,
      text,
      at: new Date().toISOString(),
      ...extra,
    });
  };
  /** この実行が自分で使った費用。実行ごとの予算は、月の使用額の増え方ではなくこれで数える（同時に動く別の実行や質問の費用が混ざらないように） */
  let runSpentUsd = 0;
  const record = (
    stage: Stage,
    role: 'lead' | 'reviewer' | 'triage',
    r: AgentRunResult,
  ) => {
    runSpentUsd += r.costUsd || 0;
    home.appendJsonl('runs.jsonl', {
      ticket: id,
      stage,
      role,
      ok: r.ok,
      costUsd: r.costUsd,
      turns: r.turns,
      at: new Date().toISOString(),
    } satisfies RunRecord);
  };

  if (!config.repos.includes(ref.repo)) {
    log(
      'error',
      `${ref.repo} は設定の repos にありません。設定に追加してください`,
    );
    return 'failed';
  }

  // 分身用の GitHub App があれば、エージェントはそのトークンで動く。本体（Issue、ラベル、マージ）は本人のトークンのまま。
  // トークンはエージェントを呼ぶ直前に毎回作る（着地だけの実行では作らない。有効期間は 1 時間で、使い回すと段階の途中で切れる）。
  // 作れないときに本人のトークンへ切り替えると、ruleset が効かない状態で黙って動いてしまうので、その呼び出しを失敗にする
  const appId = config.agentApp?.appId;
  const mint = deps.mintAgentToken ?? mintAgentToken;
  const runAgentAs = async (
    o: Omit<AgentRunOptions, 'ghToken' | 'appIdentity' | 'systemAppend'>,
    /** 段階の作業とレビューのとき、その段階。同じ段階の過去のフィードバックを先に入れる */
    stage?: Stage,
  ): Promise<AgentRunResult> => {
    const systemPrompt = systemAppend(home.profile(), {
      appIdentity: Boolean(appId),
      feedback: similarFeedback(
        home.readJsonl<FeedbackRow>('feedback.jsonl'),
        stage,
        ref.repo,
      ),
    });
    if (!appId)
      return agent({ ...o, systemAppend: systemPrompt, ghToken: ownerToken });
    let token: string;
    try {
      const key = deps.auth.agentAppKey;
      if (!key)
        throw new Error(
          '分身用の GitHub App の秘密鍵が読み込まれていません。設定で .pem を読み込んでください',
        );
      ({ token } = await mint({
        appId,
        privateKey: key,
        repo: ref.repo,
        signal,
      }));
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        costUsd: 0,
        turns: 0,
        blocked: [],
      };
    }
    secrets.push(token);
    tracker.setSecrets(secrets);
    return agent({
      ...o,
      systemAppend: systemPrompt,
      ghToken: token,
      appIdentity: true,
    });
  };

  // PR を作る身元（9 章）。分身用の GitHub App があればその身元、無ければ（または使えなければ）本人の gh
  const creators = pullCreators({
    owner: tracker,
    appId,
    agentAppKey: deps.auth.agentAppKey,
    repo: ref.repo,
    mint,
    ghFor:
      deps.ghFor ?? ((token) => ghCli({ ...process.env, GH_TOKEN: token })),
    signal,
    onToken: (token) => {
      secrets.push(token);
      tracker.setSecrets(secrets);
    },
  });
  // assist は PR を出さない任せ方。アプリが勝手に PR を作らない（エージェントが出そうとしたらガードが止めて聞く。本人が「PR を作って続ける」を押したときだけ作る）
  const autoPr = config.autonomy !== 'assist';

  ticket = await tracker.getTicket(ref);
  const owner = await tracker.viewer();
  if (ticket.author !== owner) {
    log('error', NOT_OWNER_ISSUE);
    return 'failed';
  }
  // 他人のコメントはプロンプトに入れない。印と返答は元から本人のものだけを信じているので、ここで落としても判定は変わらない
  const getComments = async () =>
    (await tracker.getComments(ref)).filter((c) => c.author === owner);
  const branch = branchName(ref, config.defaults.branch_prefix);
  // マージのあとで落ちたとき（印を書く前、done にする前）に、記録を直す。Issue は PR のマージ（Closes #N）で閉じる
  if (
    (ticket.state === 'closed' || ticket.stage === 'report') &&
    routeFor(ticket.kind, routesOf(kinds)).includes('implementation')
  ) {
    const recovered = await recordMergeIfMissed({
      signal,
      ref,
      branch,
      baseBranch: config.defaults.base_branch,
      autonomy: config.autonomy,
      owner,
      comments: await getComments(),
      tracker,
      workspaces,
      gitLock: (fn, stop) => locks.run(`git:${ref.repo}`, fn, stop),
      exec,
      approvals: home.readJsonl<ApprovalRecord>('state/approvals.jsonl'),
      consultations: home.readJsonl<ConsultationRecord>(
        'state/consultations.jsonl',
      ),
      answers: home.readJsonl<AnswerRecord>('state/answers.jsonl'),
      log: (kind, text) => log(kind, text),
    });
    if (signal.aborted) return 'canceled';
    if (recovered === 'recorded') {
      await tracker.setStage(ticket, 'done');
      log('done', '完了しました（マージ済みの PR の記録を書きました）');
      return 'done';
    }
    if (recovered === 'foreign' && ticket.stage !== 'done') {
      await tracker.setStage(ticket, 'done');
      log(
        'done',
        '完了しました（マージ済みの PR は、分身のマージではないので印は書いていません）',
      );
      return 'done';
    }
  }
  if (ticket.state === 'closed') {
    log('info', 'Issue は閉じています');
    return 'done';
  }
  if (ticket.stage === 'done') {
    log('info', '完了しています');
    return 'done';
  }

  let comments = await getComments();
  /** この reason の最後の相談に、本人がどの選択肢を選んだか。返信があるだけでは選んだことにならない（chosen-option.ts） */
  const chosenFor = (reason: string) =>
    chosenOption({
      ticket: id,
      owner,
      comments,
      reason,
      consultations: home.readJsonl<ConsultationRecord>(
        'state/consultations.jsonl',
      ),
      answers: home.readJsonl<AnswerRecord>('state/answers.jsonl'),
    });
  /**
   * 本人がアプリで、この選択肢を選んだ記録があるか。実行を進める・確認を飛ばす・再試行する・数え直すなど、決まりを緩める効果に使う。
   * Issue に直接書いた返信は、本人の名前で分身も書けるので、緩める効果には使わない
   */
  const recordedChoice = (reason: string, label: string) => {
    const c = chosenFor(reason);
    return c?.recorded === true && c.label === label;
  };
  /**
   * 報告だけの種類（changes: none）をコードを変える種類に広げてよいか。広げるとコミット、push、PR が許されるので、アプリで「機能として進める」を選んだ記録がある場合だけ。
   * Issue に直接書いた返信は、本人の名前で分身も書けるので使わない
   */
  const widenChosen = () => {
    const c = chosenFor('investigation_widen');
    if (c?.recorded !== true || c.label !== WIDEN_LABEL) return false;
    // 1 回の答えで広げるのは 1 回だけ。広げたあとに種類が報告だけの種類へ戻されたら、答えは使い切っている
    const at = comments.findIndex((x) => x.id === c.reply.id);
    return !comments.some(
      (x, i) => i > at && x.author === owner && x.marker?.kind === 'route',
    );
  };
  let notes: string[] = [];
  /** 許可は要らない、または本人が答えた依頼を伝えて、同じステージをやり直したステージ（1 回の実行で 1 回まで） */
  const rerunForRequests = new Set<Stage>();

  // エスカレーション中なら、本人の返答を待つ（11.2）
  if (ticket.needsHuman) {
    const { escalation, replies } = humanRepliesAfterEscalation(
      comments,
      owner,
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
    // 仕様の承認に「やめる」と答えた。返答待ちを解かず、実装に進まない（止めるのは安全側なので、アプリの記録が無い返信でも守る）。
    // 返答待ちのまま実行のたびにここへ来るので、同じ返答のフィードバックは 1 回だけ書く
    const stopped =
      escalation?.marker?.attrs.reason === 'spec_approval' &&
      chosenFor('spec_approval')?.label === SPEC_STOP_LABEL;
    const sourceUrl = replies.at(-1)?.url;
    if (
      !stopped ||
      !home
        .readJsonl<{ source_url?: string }>('feedback.jsonl')
        .some((r) => r.source_url === sourceUrl)
    )
      home.appendJsonl('feedback.jsonl', {
        decision: escalation?.marker?.attrs.id,
        signal: 'comment',
        text: answer,
        source_url: sourceUrl,
        harvested_at: new Date().toISOString(),
        applied: false,
        stage: ticket.stage,
        reason: escalation?.marker?.attrs.reason,
      } satisfies FeedbackRow);
    if (stopped) {
      if (escalation) recordConsumed(home, id, escalation.id);
      log(
        'info',
        '仕様の承認で「やめる」と答えたので、実装には進まず、判断待ちのまま止めます',
      );
      return 'waiting';
    }
    ticket = await tracker.setNeedsHuman(ticket, false);
    // 返答待ちを解いたあとに書く（解く前に落ちたら、答えは「読んでいない」のままなので、続きを進めるで拾い直せる）
    if (escalation) recordConsumed(home, id, escalation.id);
    log('info', '本人の返答を受け取りました。続きから進めます');
  }
  // 返答を回収したあと、段階の作業の前に、未反映のフィードバックから profile を育てる（12.3 の 2）。失敗しても実行は続ける
  await reflectFeedback({
    home,
    auth: deps.auth,
    agent,
    now: () => new Date(),
    exec,
    log: (kind, text) => log(kind, text),
    signal,
    lock: (fn) => locks.run('profile', fn, signal),
  });
  /**
   * 報告だけの種類の、広げる確認に「報告だけで終える」と答えた。手順（routes）が分かってから、結果共有に進める。
   * 毎回の実行で記録から決める（返答待ちを解いたあとに落ちても、次の実行で結果共有に進めるように）。
   * 広げない側の効果なので、Issue に直接書いた返信でも認める
   */
  const reportOnly = () =>
    reportsOnly(kinds, (ticket as Ticket).kind) &&
    chosenFor('investigation_widen')?.label === REPORT_ONLY_LABEL;

  // ワークスペース（8 章）
  const known = home.readJsonl<{ branch: string; path: string }>(
    'state/workspaces.jsonl',
  );
  let workspace: string;
  try {
    workspace = await locks.run(
      `git:${ref.repo}`,
      () =>
        workspaces.ensure(
          ref.repo,
          branch,
          config.defaults.base_branch,
          (text) => log('error', text),
        ),
      signal,
    );
  } catch (error) {
    if (!(error instanceof LockAbortedError)) throw error;
    log('info', '中止しました');
    return 'canceled';
  }
  let git: Gits;
  try {
    git = gitsFor(exec, await workspaces.gitTrust(ref.repo, workspace, branch));
    git.assertWorkspace();
  } catch (error) {
    log('error', error instanceof Error ? error.message : String(error));
    return 'failed';
  }
  const workflow: Workflow = await loadWorkflow(
    githubWorkflowReader(tracker, ref.repo, config.defaults.base_branch),
    `GitHub の ${config.defaults.base_branch}:WORKFLOW.md`,
    kinds,
  );
  for (const w of workflow.warnings) log('info', w);
  const routes = workflow.routes;
  // 「報告だけで終える」は、種類を広げずに結果共有へ進む。同じステージを回すと、また同じ変更を求めて同じ確認が出る
  if (
    reportOnly() &&
    routeFor(ticket.kind, routes).includes('report') &&
    ticket.stage !== 'report'
  ) {
    log('stage', '報告だけで終えるので、結果共有に進みます');
    ticket = await tracker.setStage(ticket, 'report');
  }
  if (!known.some((w) => w.branch === branch && w.path === workspace)) {
    home.appendJsonl('state/workspaces.jsonl', {
      ticket: id,
      branch,
      path: workspace,
    });
    if (workflow.hooks.after_create) {
      log('info', '作業用のコピーの準備コマンドを実行しています');
      // ベースブランチから作った直後（ベースより先のコミットが無い）なら、エージェントが書いたものはまだ無く、
      // WORKFLOW.md も GitHub のベースから読む。依存の入れ直し（mise install など）が本人の環境に頼ることも多いので、外で動かす。
      // ブランチが既にある（別の Mac で続きから、前に push 済み）と、エージェントが書いたコードが入っている。
      // 数えられないときも、サンドボックスに入れる
      const base = config.defaults.base_branch;
      const fresh = await git
        .ticket(['rev-list', '--count', `origin/${base}..HEAD`])
        .then((n) => n.trim() === '0')
        .catch(() => false);
      if (fresh)
        await runHook(workflow.hooks.after_create, workspace, git.hookEnv());
      else
        await sandboxed(workflow.hooks.after_create, workspace, git.hookEnv());
    }
  }
  if (workflow.hooks.before_run) {
    try {
      await sandboxed(workflow.hooks.before_run, workspace, git.hookEnv());
    } catch (e) {
      if (e instanceof SandboxUnavailableError) {
        log(
          'error',
          `サンドボックスを起動できないため、before_run を動かさず、実行を止めました: ${e.message}`,
        );
        return 'failed';
      }
      log('error', `before_run: ${String(e)}`);
    }
  }
  log('info', '作業用のコピーを用意しました', {
    workspace,
    workflow: workflow.source,
    branch,
  });

  const gitAccess = {
    commonDir: git.trust.commonDir,
    gitDir: git.trust.gitDir,
    branch,
    baseBranch: config.defaults.base_branch,
  };
  const guardBase = {
    workspace,
    baseBranch: config.defaults.base_branch,
    escalateOn: workflow.escalation.always,
    autonomy: config.autonomy,
  };
  // 再起動後も「実行の記録」を見せるため、画面に出すものは log に書く（readRunLog が読み戻す）
  const onAgentEvent = (e: AgentEvent) =>
    log(
      e.kind === 'denied' ? 'denied' : e.kind === 'tool' ? 'tool' : 'agent',
      e.text,
    );

  // 種類もステージのコメントも無ければ、先に種類を決める（導入前のチケットは、定義の先頭の種類の手順で続ける）。
  // 種類のラベルがあるのに定義に無い（定義から消した）チケットも、まだ何も進めていなければ振り分け直す。
  // もう進んでいる（ステージのコメントがある）なら、AI が別の種類に決めて、コードを変えない種類で進めたものにコードを変える手順を足したり、
  // 実装やレビューを飛ばしたりしないよう、振り分けず、本人に種類を選んでもらう
  const staleKindLabel = ticket.kind
    ? undefined
    : ticket.labels.find((l) => l.startsWith(KIND_LABEL_PREFIX));
  const staleKind = staleKindLabel !== undefined;
  const hasStageComment = comments.some((c) => c.marker?.kind === 'stage');
  if (staleKind && hasStageComment && !signal.aborted) {
    const already = ticket.needsHuman;
    if (!already) ticket = await tracker.setNeedsHuman(ticket, true);
    log(
      already ? 'info' : 'escalated',
      `種類のラベル（${staleKindLabel}）が definitions.yaml に無く、もう進めたチケットなので、振り分け直さずに止めます。definitions.yaml にその種類を戻すか、画面で種類を選び直してください`,
    );
    return already ? 'waiting' : 'escalated';
  }
  if (!ticket.kind && !hasStageComment && !signal.aborted) {
    // 前回、振り分けのコメントを書いたあとでラベルの書き込みに失敗していたら、AI をやり直さず印の種類を付け直す
    const marked = comments.findLast(
      (c) => c.author === owner && c.marker?.kind === 'triage',
    )?.marker?.attrs.kind;
    const markedKind = findKind(kinds, marked);
    if (markedKind) {
      const kind = markedKind.id;
      ticket = await tracker.setKind(ticket, kind);
      const markedRoute = routeFor(kind, routes);
      if (!staleKind || !markedRoute.includes(ticket.stage))
        ticket = await tracker.setStage(ticket, markedRoute[0] as Stage);
      log(
        'info',
        `振り分けは済んでいるので、種類を「${markedKind.name}」に付け直します`,
      );
    } else {
      const remaining =
        home.loadConfig().claude.monthly_budget_usd - monthSpend(home);
      if (remaining <= 0) {
        log(
          'error',
          '今月の予算に達しています。設定で上限を変えるまで止めます',
        );
        return 'budget';
      }
      log('stage', '種類を振り分けます');
      const triage = await runAgentAs({
        prompt: triagePrompt({ ticket, comments, kinds, routes, priority }),
        cwd: workspace,
        twinHome: home.dir,
        git: gitAccess,
        auth: deps.auth,
        guard: { ...guardBase, readOnly: true },
        schema: triageSchema(kinds) as unknown as Record<string, unknown>,
        maxTurns: TRIAGE_MAX_TURNS,
        model: config.claude.model,
        maxBudgetUsd: Math.min(TRIAGE_MAX_BUDGET_USD, remaining),
        signal,
        onEvent: onAgentEvent,
      });
      record(ticket.stage, 'triage', triage);
      if (!triage.ok || !isTriageOutput(triage.output, kinds)) {
        if (signal.aborted) return 'canceled';
        // 定義に無い種類を答えたときは、未判定のまま止める（ラベルを付けない。次の実行でまた振り分ける）
        const unknownKind =
          triage.ok &&
          typeof (triage.output as { kind?: unknown } | undefined)?.kind ===
            'string'
            ? `定義に無い種類「${(triage.output as { kind: string }).kind}」が返りました（未判定のままにします。definitions.yaml の種類: ${kinds.map((k) => k.id).join('、')}）`
            : undefined;
        log(
          'error',
          `振り分けに失敗しました: ${unknownKind ?? triage.error ?? '出力の形が違います'}`,
        );
        return 'failed';
      }
      const route = routeFor(triage.output.kind, routes);
      // コメントを先に書く。ラベルのあとで落ちると、ゴールの読み戻し先が無いまま進んでしまう
      await tracker.comment(
        ref,
        triageComment(triage.output, skippedStages(route), ref.repo, kinds),
      );
      const labels = finishWrites();
      ticket = await labels.setKind(ticket, triage.output.kind);
      const { urgent, important } = triage.output;
      if (typeof urgent === 'boolean' && typeof important === 'boolean') {
        // 優先度は付け足しの記録。書けなくても、種類とステージは進める
        try {
          recordTwinPriority(home, id, {
            urgent,
            important,
            reason: triage.output.priority_reason ?? '',
          });
        } catch (e) {
          log(
            'info',
            `優先度を記録できませんでした（未設定のまま進めます）: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      } else
        log('info', '優先度の判断が返らなかったので、未設定のままにします');
      if (!staleKind || !route.includes(ticket.stage))
        ticket = await labels.setStage(ticket, route[0] as Stage);
      comments = await getComments();
      log(
        'info',
        `種類: ${kindName(kinds, triage.output.kind)}（${triage.output.reason}）`,
      );
    }
  }
  // ステージのラベルが無ければ手順の最初から（6.1）
  if (!hasStageLabel(ticket.labels))
    ticket = await tracker.setStage(
      ticket,
      routeFor(ticket.kind, routes)[0] as Stage,
    );

  const escalate = async (
    reason: string,
    raw: Escalation,
    details?: Parameters<typeof escalationComment>[3],
    attrs?: Record<string, string>,
    /** 許可できる操作の記録（止めた時点の入力）。許可の選択肢を出す確認だけに渡す */
    permit?: { stage: Stage; calls: DeniedCall[] },
    /** 相談の記録に足す値（分身が先に許可を求めた依頼の SHA-256、上限で聞かなかった依頼、「この操作なしで続ける」の番号、アプリが全文を出すための入力） */
    extra?: Pick<
      ConsultationRecord,
      | 'stage'
      | 'requested'
      | 'skipped'
      | 'declineOption'
      | 'operations'
      | 'kinds'
    >,
  ) => {
    // 判断を聞く相談は、出す直前に 3 つの視点で検討して磨く（11.4）。失敗しても、元の確認をそのまま出す
    const drafted =
      !signal.aborted && panelApplies(reason, permit, details)
        ? await refineEscalation({
            home,
            auth: deps.auth,
            agent,
            now: () => new Date(),
            reason,
            ticket: ticket as Ticket,
            escalation: raw,
            log: (kind, text) => log(kind, text),
            signal,
          })
        : raw;
    // 検討のあいだに本人が止めたら、相談は出さない
    if (signal.aborted) return 'canceled' as const;
    // 確認の文は、分身が書いたものも、分身の文を引用して組んだものも、公開の場に書く前に無害化する
    const e = sanitizeEscalation(drafted, ref.repo);
    const n =
      comments.filter((c) => c.marker?.kind === 'escalation').length + 1;
    const escalationId = `e-${ref.repo.replace('/', '-')}-${ref.number}-${n}`;
    // 分身が書いた選択肢が許可の文面を真似ても、許可の選択肢には見えないようにする（許可は core の記録だけが決める）
    const shown = permit
      ? e
      : {
          ...e,
          options: e.options.map((o) =>
            o.label.trim() === PERMIT_OPTION_TEXT
              ? {
                  ...o,
                  label: `${o.label}（分身が書いた文。実行の許可ではありません）`,
                }
              : o,
          ),
        };
    const body = escalationComment(
      escalationId,
      reason,
      shown,
      // 止めた操作の詳細も、宛先など、エージェントの入力から取った文字を含むので無害化する
      details && {
        summary: sanitizeLine(details.summary, { repo: ref.repo }),
        body: sanitizeProse(details.body, { repo: ref.repo }),
      },
      attrs,
    );
    const posted = await tracker.comment(ref, body);
    // 確認の印は本人のアカウントで誰でも書けるので、分身の本体が出したことを記録する。マージの確認は、この記録にあるものだけを読む。
    // 選択肢の文面も残す（あとでコメントが書き換えられたら、文での返答は選択肢を決めない）
    home.appendJsonl('state/consultations.jsonl', {
      ticket: id,
      commentId: posted.id,
      reason,
      labels: parseEscalation(body).options.map((o) => o.text),
      ...(attrs?.head ? { head: attrs.head } : {}),
      ...extra,
    } satisfies ConsultationRecord);
    if (permit) {
      home.appendJsonl(DENIALS_FILE, {
        ticket: id,
        commentId: posted.id,
        escalationId,
        stage: permit.stage,
        permitOption: PERMIT_OPTION_NUMBER,
        calls: permit.calls,
        at: new Date().toISOString(),
      } satisfies DenialRecord);
      log(
        'info',
        `許可できる操作の記録を残しました（確認 ${escalationId}、${permit.calls.length} 件）`,
      );
    }
    ticket = await finishWrites().setNeedsHuman(ticket as Ticket, true);
    if (signal.aborted) return 'canceled' as const;
    log('escalated', `本人に確認: ${e.headline}`);
    return 'escalated' as const;
  };

  /**
   * 戻り先が今の手順に無ければ、そのステージを含む最小の手順まで種類を広げてから移る。
   * どの種類にも無ければ undefined（手順に無いステージへ置くと、あとで黙って先へ進んでしまう）
   */
  const goTo = async (to: Stage): Promise<Ticket | undefined> => {
    // 戻ると決めたコメントは投稿済みなので、途中で止められても移るところまで終える
    const writer = finishWrites();
    const current = ticket as Ticket;
    if (routeFor(current.kind, routes).includes(to))
      return writer.setStage(current, to);
    const widened = widenKind(current.kind, to, routes, kinds);
    if (!widened) return undefined;
    await writer.comment(ref, routeComment(current.kind, widened, to, kinds));
    log(
      'stage',
      `${STAGE_LABEL[to]}が要るので、種類を「${kindName(kinds, widened)}」に広げます`,
    );
    return writer.setStage(await writer.setKind(current, widened), to);
  };

  /**
   * PR があることを確かめ、無ければ分身の本体が draft で作る。作る条件は GitHub が見せるものだけ（pull-request.ts）。
   * 作れなければ、1 回やり直してから、本人に聞く（「PR を手で作る」案は出さない）。聞いたときだけ、その return を返す
   */
  let prKnown = false;
  /** この作業ブランチの open の PR の番号（ensurePr で分かったもの） */
  let prNumber: number | undefined;
  const prContext = (proposal?: PullProposal) => {
    const t = ticket as Ticket;
    return {
      tracker,
      repo: ref.repo,
      branch,
      baseBranch: config.defaults.base_branch,
      ticket: { number: t.number, title: t.title, kind: t.kind },
      kinds,
      proposal,
      secrets,
      creators,
    };
  };
  const ensurePr = async (
    proposal?: PullProposal,
    /** 閉じた PR を、聞かずに通す（実装の最初で、本人が閉じた PR の確認に答えたあと。実装をやり直してから、もう一度聞く） */
    closedOk = false,
  ) => {
    if (!autoPr || prKnown) return undefined;
    const result = await ensurePullRequestWithRetry(
      prContext(proposal),
      deps.sleep,
      (error) =>
        log(
          'info',
          `PR を作れませんでした。もう一度試します: ${plainGitHubError(error, secrets)}`,
        ),
    );
    switch (result.kind) {
      case 'exists':
        prKnown = true;
        prNumber = result.number;
        return undefined;
      case 'merged':
        // マージ済みの PR がある。作るものは無い（あとの手順が、マージ済みとして扱う）
        prKnown = true;
        log('info', `PR #${result.number} はマージ済みです。PR は作りません`);
        return undefined;
      case 'closed':
        // 閉じた PR は、本人が断ったものかもしれない。作り直さず、本人に聞く
        if (closedOk) return undefined;
        return escalate('pr_closed', prClosedEscalation(result));
      case 'created':
        prKnown = true;
        prNumber = result.number;
        log(
          'info',
          `draft の PR #${result.number} を作りました（${
            result.identity === 'agent'
              ? '分身用の GitHub App の身元'
              : `本人の gh の身元。${result.fallback ?? '分身用の GitHub App が設定されていないため'}`
          }）: ${result.url}`,
        );
        return undefined;
      case 'no_branch':
      case 'not_ahead':
        // 作るものが無い（ブランチが無い、変更が無い）。これまでの扱い（変更なしの完了など）に任せる
        return undefined;
      case 'failed':
        return escalate(
          'pr_failed',
          prFailedEscalation(
            result.error,
            branch,
            config.defaults.base_branch,
            secrets,
          ),
        );
    }
  };

  /**
   * 実装の提案（title、body）で、すでにある PR の文を更新する。再実行では、PR を実装の前に既定の文で作るので、
   * 提案は実装が終わってからでないと使えない。本人が編集した PR は、書き換えない（pull-request.ts の refreshPullText）
   */
  const refreshPr = async (proposal: PullProposal | undefined) => {
    if (!autoPr || !proposal || prNumber === undefined) return;
    const result = await refreshPullText(prContext(proposal), prNumber);
    if (result === 'updated')
      log(
        'info',
        `PR #${prNumber} のタイトルと本文を、実装が書いた文に更新しました`,
      );
    else if (result === 'edited')
      log(
        'info',
        `PR #${prNumber} は編集されている（またはエージェントが作った）ので、タイトルと本文は書き換えません`,
      );
    else if (result === 'failed')
      log('error', `PR #${prNumber} のタイトルと本文を更新できませんでした`);
  };

  /** 報告だけの種類（changes: none）はコミットも push もしない決まり。ガードをすり抜けた分を、git で確かめて記録する */
  const verifyNoDelivery = async (workBranch: string, baseBranch: string) => {
    const kindLabelName = () => kindName(kinds, (ticket as Ticket).kind);
    try {
      const ahead = (
        await git.ticket(['rev-list', '--count', `origin/${baseBranch}..HEAD`])
      ).trim();
      const pushed = (
        await git.root(['ls-remote', '--heads', 'origin', workBranch])
      ).trim();
      if (ahead !== '0')
        log(
          'error',
          `「${kindLabelName()}」は報告だけの種類なのに、作業ブランチにコミットが ${ahead} 件あります。内容を確かめてください`,
        );
      if (pushed)
        log(
          'error',
          `「${kindLabelName()}」は報告だけの種類なのに、作業ブランチ（${workBranch}）が push されています。内容を確かめてください`,
        );
    } catch (error) {
      log(
        'error',
        `報告だけの種類の後の確認ができませんでした: ${String(error)}`,
      );
    }
  };

  /**
   * 仕様の段階はコミットも push もしない決まり。ガードをすり抜けた分を、段階の前後の git の状態の違いで確かめて記録する。
   * 報告だけの種類のように origin/base との差で見ないのは、レビューから ② に戻って仕様を書き直すとき、作業ブランチに前の実装のコミットが既にあるため
   */
  const gitDelivery = async (workBranch: string) => ({
    head: (await git.ticket(['rev-parse', 'HEAD'])).trim(),
    pushed: (
      await git.root(['ls-remote', '--heads', 'origin', workBranch])
    ).trim(),
  });
  const verifySpecNoDelivery = async (
    workBranch: string,
    before: Awaited<ReturnType<typeof gitDelivery>> | undefined,
  ) => {
    if (!before) return;
    try {
      const after = await gitDelivery(workBranch);
      if (after.head !== before.head)
        log(
          'error',
          '仕様の段階は書くだけなのに、作業ブランチにコミットが増えています。内容を確かめてください',
        );
      if (after.pushed !== before.pushed)
        log(
          'error',
          `仕様の段階は書くだけなのに、作業ブランチ（${workBranch}）の push が変わっています。内容を確かめてください`,
        );
    } catch (error) {
      log('error', `仕様の段階の後の確認ができませんでした: ${String(error)}`);
    }
  };

  /** 完了のログに添える、マージについて実際に起きたこと */
  let landedNote: string | undefined;

  // 同じ実行の中で、実装に戻して片付けさせるのは 1 回だけ。2 回目は本人に聞く（片付かない原因は、リードを回しても変わらない）
  let unpushedSeen = false;
  let dirtySeen = false;
  for (let step = 0; step < MAX_STEPS; step++) {
    if (signal.aborted) {
      log('info', '中止しました');
      return 'canceled';
    }
    const stage = ticket.stage;
    const scope = scopeFrom(comments, owner);
    if (stage === 'done') {
      log(
        'done',
        landedNote ? `完了しました（${landedNote}）` : '完了しました',
      );
      return 'done';
    }
    // 種類を変えたあとなどで手順に無いステージにいるときは、手順の次のステージへ移す
    const route = routeFor(ticket.kind, routes);
    if (!route.includes(stage)) {
      // 実装を済ませたまま、レビューの無い手順へ移ってはいけない。本人が答えたあとは、その判断に従って進む
      if (
        !route.includes('review') &&
        (stage === 'implementation' ||
          stage === 'review' ||
          comments.some(
            (c) =>
              c.author === owner &&
              c.marker?.kind === 'stage' &&
              c.marker.attrs.stage === 'implementation',
          )) &&
        !recordedChoice('review_gap', REVIEW_GAP_REPORT_LABEL)
      )
        return escalate('review_gap', reviewGapEscalation(ticket.kind, kinds));
      const to = nextStage(stage, route);
      log(
        'stage',
        `${STAGE_LABEL[stage]}は「${ticket.kind ? kindName(kinds, ticket.kind) : '未判定'}」の手順に無いので${STAGE_LABEL[to]}に進みます`,
      );
      ticket = await tracker.setStage(ticket, to);
      continue;
    }

    // 予算（9.4）
    const spent = monthSpend(home);
    // 動いているあいだに本人が下げることがあるので、段階ごとに読み直す
    const budget = home.loadConfig().claude.monthly_budget_usd;
    if (spent >= budget) {
      log(
        'error',
        `今月の予算（$${budget}）に達しました（使用 $${spent.toFixed(2)}）。設定で上限を変えるまで止めます`,
      );
      return 'budget';
    }
    const runSpent = runSpentUsd;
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

    // PR が要る段階（実装、レビュー、結果共有）の最初に、PR があることを確かめる。古い状態から再開したチケット
    // （PR を作れないまま止まったものなど）も、ここで PR ができて先へ進める
    // 実装は、前に一度動いたあと（再実行）だけ。初めての実装の前に、ブランチも PR も要らない
    if (
      autoPr &&
      route.includes('implementation') &&
      (stage === 'review' ||
        stage === 'report' ||
        (stage === 'implementation' &&
          comments.some(
            (c) =>
              c.author === owner &&
              c.marker?.kind === 'stage' &&
              c.marker.attrs.stage === 'implementation',
          )))
    ) {
      const lastAsk = comments.findLast(
        (c) => c.author === owner && c.marker?.kind === 'escalation',
      );
      const lastReason = lastAsk?.marker?.attrs.reason;
      // 「閉じた PR がある」に「方針を書いて指示する」と答えたときだけ、閉じた PR を聞かずに実装をやり直す（やり直しのあとで、また聞く）。
      // 「再オープンした」や、選択肢ではない返信は、PR の今の状態を見て、閉じたままならすぐ聞き直す（実装は動かさない）
      const directedPastClosed =
        stage === 'implementation' &&
        lastReason === 'pr_closed' &&
        recordedChoice('pr_closed', WRITE_LABEL);
      // 「PR を作れなかった」に「もう一度試す」以外で答えたときは、リードが方針を受け取って動くまで PR を作らない（作るのは、実装のあと）
      const retryNotChosen =
        stage === 'implementation' &&
        lastReason === 'pr_failed' &&
        !prRetryRequested(comments, owner, chosenFor);
      const asked = retryNotChosen
        ? undefined
        : await ensurePr(undefined, directedPastClosed);
      if (asked) return asked;
    }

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

    // マージの確認に本人が答えたあとは、結果共有をやり直さず、答えに従って着地する
    const readLanding = (read: TicketComment[]) => {
      const records = {
        ticket: id,
        consultations: home.readJsonl<ConsultationRecord>(
          'state/consultations.jsonl',
        ),
        answers: home.readJsonl<AnswerRecord>('state/answers.jsonl'),
      };
      return {
        records,
        reply: landingAnswer(read, owner, records, (kind, text) =>
          log(kind, text),
        ),
      };
    };
    const landingReply =
      stage === 'report' ? readLanding(comments).reply : undefined;
    // 承認された仕様。本人の承認は、アプリで「承認する」を選んだ記録があり、その仕様のコメントより後の返答のときだけ（Issue に直接書いた返信は使わない）
    const specChoice = chosenFor('spec_approval');
    const specApproved = approvedSpec(
      comments,
      owner,
      home.readJsonl<ApprovalRecord>('state/approvals.jsonl'),
      id,
      specChoice?.recorded === true && specChoice.label === SPEC_APPROVE_LABEL
        ? specChoice.reply
        : undefined,
    );
    // 前回、ステージのコメントを書いたあとで落ちていたら、リードはやり直さない（7.5）
    // 「PR を作れなかった」確認に「もう一度試す」と答えたときは、実装をやり直さず、PR を作る手順だけをやり直す（上で済んでいる）
    // 仕様が承認されていれば（AI レビューか本人）、仕様を書き直さず、実装へ進む
    const resumed = landingReply
      ? { approved: true }
      : stage === 'spec' && specApproved
        ? { approved: true }
        : stage === 'spec'
          ? // 印だけの approve は承認にしない。承認は approvedSpec（記録との突き合わせ）だけが決める
            resumableStage(comments, stage, owner) && { approved: false }
          : (resumableStage(comments, stage, owner) ??
            (stage === 'implementation' &&
            prRetryRequested(comments, owner, chosenFor)
              ? { approved: false }
              : undefined));
    let pullProposal: PullProposal | undefined;
    if (resumed && !landingReply)
      log(
        'info',
        `${STAGE_LABEL[stage]}は成果のコメントが済んでいるので、続きから進めます`,
      );
    if (!resumed) {
      log('stage', `${STAGE_LABEL[stage]}を進めています`);
      // 本人が許可した操作は、答えが始めたこの実行のリードにだけ渡す。いまの確認への、アプリが書いた答えのままのものに限る
      // （答えのあとに本人が別の返信を書いたら、渡さない）
      const lastAsk = comments.findLast(
        (c) => c.author === owner && c.marker?.kind === 'escalation',
      );
      const lastReply = humanRepliesAfterEscalation(comments, owner).replies.at(
        -1,
      );
      const grantSession = GrantSession.open(
        home,
        id,
        stage,
        (g) =>
          lastAsk?.id === g.commentId && lastReply?.id === g.answerCommentId,
        (text) => log('info', text),
      );
      // リードが動く文脈。先に許可を求められた操作も、同じ文脈で判定する
      const leadGuard =
        reportsOnly(kinds, ticket.kind) ||
        stage === 'report' ||
        stage === 'spec'
          ? {
              ...guardBase,
              noDelivery: true,
              noDeliveryReason: reportsOnly(kinds, ticket.kind)
                ? ('report_only_kind' as const)
                : stage === 'spec'
                  ? ('spec' as const)
                  : ('report' as const),
            }
          : guardBase;
      const beforeLead =
        stage === 'spec'
          ? await gitDelivery(branch).catch(() => undefined)
          : undefined;
      const lead = await runAgentAs(
        {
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
            scope,
            // 仕様は、仕様の段階を通ったチケットの実装・レビュー・結果共有にだけ入れる
            spec:
              stage === 'implementation' ||
              stage === 'review' ||
              stage === 'report'
                ? specApproved?.spec
                : undefined,
            kind: ticket.kind,
            route,
            permits: grantSession.entries.map((e) => ({
              n: e.n,
              tool: e.tool,
              input: e.input,
              ...(e.requested ? { requested: true } : {}),
            })),
          }),
          cwd: workspace,
          twinHome: home.dir,
          git: gitAccess,
          auth: deps.auth,
          grants: grantSession.entries.length ? grantSession : undefined,
          // 報告だけの種類を読み取り専用にすると、実際に動かして確かめること（install、build、実行）ができない。
          // 届ける操作（コミット、push、PR）だけを止める
          // 結果共有は要約を書くだけ。承認のあとにコードを変えさせない
          guard: leadGuard,
          schema: stageSchema(stage) as unknown as Record<string, unknown>,
          maxTurns: workflow.agent.max_turns ?? config.claude.max_turns,
          model: config.claude.model,
          maxBudgetUsd: allowance,
          signal,
          onEvent: onAgentEvent,
        },
        stage,
      );
      const grantReport = grantSession.finish();
      record(stage, 'lead', lead);
      if (reportsOnly(kinds, ticket.kind))
        await verifyNoDelivery(branch, config.defaults.base_branch);
      if (stage === 'spec') await verifySpecNoDelivery(branch, beforeLead);
      if (signal.aborted || !lead.ok || !isStageOutput(lead.output)) {
        // 許可した操作を使ったあとで終わったときも、使ったことを Issue に残す（ステージのコメントは書けない）
        if (grantReport.some((r) => r.status === 'used'))
          await finishWrites()
            .comment(ref, grantOnlyComment(stage, grantReport))
            .catch((e: unknown) =>
              log(
                'error',
                `許可した操作の記録を Issue に書けませんでした: ${String(e)}`,
              ),
            );
        if (signal.aborted) return 'canceled';
        if (lead.error === 'error_max_turns') {
          return escalate('max_turns', maxTurnsEscalation(stage, lead.turns));
        }
        log(
          'error',
          `エージェントが失敗しました: ${lead.error ?? '出力の形が違います'}`,
        );
        return 'failed';
      }
      const out: StageOutput = lead.output;
      // 仕様の段階は、受け入れ基準を 1 つも読めなければ失敗にする（基準の無い仕様では、承認も照合もできない）
      const spec =
        stage === 'spec' && out.outcome === 'advance'
          ? parseSpec(out, ref.repo)
          : undefined;
      if (stage === 'spec' && out.outcome === 'advance' && !spec) {
        log('error', '仕様の受け入れ基準を 1 つも読めませんでした');
        return 'failed';
      }
      const overLimit = spec && specOverLimit(spec);
      if (overLimit) {
        log('error', `仕様を書けませんでした: ${overLimit}`);
        return 'failed';
      }
      pullProposal = parsePullProposal(out.pull_request);
      notes = [];
      // 画面のチケットの面だけが読む。公開のコメントにも、相談の文脈にも載せない。書けなくてもステージは続ける
      const summary = parseTicketSummary(out.ticket_summary);
      if (summary)
        try {
          saveTicketSummary(home, {
            ticket: id,
            text: summary,
            stage,
            at: new Date().toISOString(),
          });
        } catch (error) {
          log(
            'error',
            `チケットの要約を保存できませんでした: ${String(error)}`,
          );
        }

      // 分身が試す前に求めた許可は、起きた拒否と同じに、本物のガードで判定する（9.3.1）
      const requests = classifyRequests(
        parsePermissionRequests(out.permission_requests),
        {
          ctx: { ...leadGuard, twinHome: home.dir },
          denied: lead.blocked,
          earlier: earlierRequests(home, id),
        },
      );
      // 依頼を理由にした相談は、1 つのチケットで MAX_REQUESTED_CONSULTATIONS 回まで。超えた分は聞かない。
      // 聞かなかった依頼は、本人に 1 回だけ伝える（上限の相談、または、ほかの相談に載せる）。伝えたあとの依頼は、本人には聞かず、分身にだけ伝えて落とす
      const budget = requestBudget(home, id);
      const overCap = budget.reached ? requests.asks : [];
      const asks = budget.reached ? [] : requests.asks;
      const silent = overCap.length > 0 && budget.notified;
      const settled = [
        ...requests.settled,
        ...(silent
          ? overCap.map((a) => droppedRequestText(String(a.op.input?.command)))
          : []),
      ];
      const capNote = overCap.length
        ? `\n${overCap
            .map(
              (a) =>
                `- 依頼（${operationLabel(a.op)}）: 許可を求められる回数の上限（${MAX_REQUESTED_CONSULTATIONS} 回）に達したため、${silent ? '聞かずに落としました' : '聞いていません'}`,
            )
            .join('\n')}`
        : '';
      await tracker.comment(
        ref,
        stageComment(
          stage,
          out,
          `r${step + 1}`,
          grantNote(grantReport) +
            requests.note +
            (requests.note || !capNote
              ? capNote
              : `\n\n（分身の本体が書いた記録: 実行前の確認の依頼）${capNote}`),
          ref.repo,
          {
            spec,
            // 結果共有には、最新の ⑤ の照合の表を添える（モデルに書き写させない）
            collation:
              stage === 'report' && specApproved
                ? readCollation(
                    comments.findLast(
                      (c) =>
                        c.marker?.kind === 'review' &&
                        c.marker.attrs.gate === 'review',
                    )?.body ?? '',
                  )
                : undefined,
          },
        ),
      );
      if (
        out.decision &&
        out.decision.alternatives.length > 0 &&
        (stage === 'selection' || out.decision.notable === true)
      ) {
        const n =
          comments.filter((c) => c.marker?.kind === 'decision').length + 1;
        await finishWrites().comment(
          ref,
          decisionComment(
            `d-${ref.repo.replace('/', '-')}-${ref.number}-${n}`,
            stage,
            out.decision,
            ref.repo,
          ),
        );
      }

      // 止めた操作があれば、分身が何と報告しても本人に回す（9.3）。分身の説明は、本人に見せる情報として付けるだけ。
      // AI が理由を書いていればそれを使い、無ければ分かることから組み立てる
      const refused = [
        ...requests.refused,
        ...(overCap.length && !silent
          ? overCap.map((a) => ({
              command: String(a.op.input?.command ?? ''),
              label: operationLabel(a.op),
              purpose: a.report?.purpose ?? '',
              without: a.report?.without ?? '',
              reason: `許可を求められる回数の上限（${MAX_REQUESTED_CONSULTATIONS} 回）に達したため、聞いていません`,
            }))
          : []),
      ];
      const skippedShas = silent
        ? []
        : overCap.map((a) => sha256Hex(canonicalJson(a.op.input)));
      const consult = [
        ...attachReports(
          lead.blocked,
          parseBlockedReports(out.blocked_actions),
        ),
        ...asks,
      ];
      const written = isEscalation(out.escalation) ? out.escalation : undefined;
      // 止めた操作があるときの相談は、分身が確認を書いていても、必ずプログラムが組む。分身の確認の選択肢は、許可に見えても
      // 許可を作らない（選んでも、分身はまた止まる）ので使わず、文章だけを「分身の説明」に添える。
      // 許可の選択肢は、止めた操作が全部「許可できる種類で、ほかの規則に触れない」もので、止めた時点の入力の記録（TWIN_HOME）がある相談にだけ付ける
      if (consult.length) {
        const permitCalls = deniedCallsFor(consult.map((k) => k.op));
        if (written)
          log(
            'info',
            '止めた操作があるので、分身が書いた確認ではなく、止めた操作の全文を見せる確認にします（分身の確認は説明として添えます）',
          );
        return escalate(
          consult[0]!.op.kind,
          blockedEscalation(stage, consult, out, permitCalls !== undefined, {
            written,
            // 全部は許可できないときだけ、単独なら許可できた操作を本人に伝える
            grantableAlone: permitCalls
              ? []
              : consult.flatMap((k, i) =>
                  deniedCallsFor([k.op]) ? [i + 1] : [],
                ),
            refused,
          }),
          blockedDetails(consult.map((k) => k.op)),
          // 画面が「実行前に確認しています」と言えるように、全件が先に求められた操作の確認には印を付ける
          asks.length === consult.length ? { requested: '1' } : undefined,
          permitCalls ? { stage, calls: permitCalls } : undefined,
          {
            stage,
            ...(asks.length
              ? {
                  requested: asks.map((a) =>
                    sha256Hex(canonicalJson(a.op.input)),
                  ),
                }
              : {}),
            ...(skippedShas.length ? { skipped: skippedShas } : {}),
            declineOption: permitCalls ? 2 : 1,
            operations: storedOperations(consult.map((k) => k.op)),
            kinds: consult.map((k) => k.op.kind),
          },
        );
      }
      if (overCap.length && !silent) {
        const ops = overCap.map((a) => a.op);
        return escalate(
          'request_cap',
          requestCapEscalation(stage, MAX_REQUESTED_CONSULTATIONS),
          blockedDetails(ops),
          { skipped: '1' },
          undefined,
          {
            stage,
            skipped: skippedShas,
            declineOption: 1,
            operations: storedOperations(ops),
            kinds: ops.map((o) => o.kind),
          },
        );
      }
      // 聞かずに決まった依頼（許可は要らない、本人が答えた）は、次の実行で分身に伝えて、同じステージをやり直す。1 回の実行で 1 回まで
      if (
        settled.length &&
        out.outcome === 'escalate' &&
        !rerunForRequests.has(stage)
      ) {
        rerunForRequests.add(stage);
        notes = settled;
        log(
          'stage',
          `${STAGE_LABEL[stage]}を、依頼への答えを伝えてやり直します`,
        );
        comments = await getComments();
        continue;
      }
      if (written && (out.outcome === 'escalate' || out.outcome === 'wontdo'))
        return escalate(out.outcome === 'wontdo' ? 'wontdo' : 'agent', written);
      if (
        out.outcome === 'escalate' ||
        (out.decision?.confidence === 'low' &&
          out.decision.reversible !== true &&
          out.outcome === 'advance')
      ) {
        return escalate(
          out.outcome === 'escalate' ? 'agent' : 'low_confidence',
          uncertainEscalation(stage, out),
        );
      }
      if (out.outcome === 'wontdo')
        return escalate('wontdo', wontdoEscalation(stage, out));
      // 「報告だけで終える」と答えたあとは、同じ確認を聞き直さない。結果共有のリードが手順の外へ戻りたいと言っても、報告をここで完了する
      const refusedBack =
        out.outcome === 'back' &&
        stage === 'report' &&
        reportOnly() &&
        !route.includes(out.back_to ?? defaultBack(stage, route));
      if (refusedBack)
        log(
          'info',
          '報告だけで終えると決まっているので、実装には戻らず、報告を完了します',
        );
      if (out.outcome === 'back' && !refusedBack) {
        let to: Stage = out.back_to ?? defaultBack(stage, route);
        // 同じステージに戻ると、同じことを繰り返す。手順の外（記載の修正の ① など）へ広げて戻れるなら戻り、無理なら聞く
        if (to === stage) {
          if (
            route.includes('problem') ||
            !widenKind(ticket.kind, 'problem', routes, kinds)
          )
            return escalate('no_route', noRouteEscalation(stage, stage));
          to = 'problem';
        }
        // 変更を作らない種類（changes: none）は変更を届けない。実装を含む種類へ広げるのは、本人に聞いてから
        if (
          reportsOnly(kinds, ticket.kind) &&
          !route.includes(to) &&
          !widenChosen()
        )
          return escalate(
            'investigation_widen',
            investigationWidenEscalation(to, {
              from: kindName(kinds, ticket.kind),
              widenTo: kindName(
                kinds,
                widenKind(ticket.kind, to, routes, kinds),
              ),
            }),
          );
        log('stage', `${STAGE_LABEL[to]}に戻ります`);
        const moved = await goTo(to);
        if (!moved) return escalate('no_route', noRouteEscalation(stage, to));
        ticket = moved;
        comments = await getComments();
        continue;
      }
    }

    // 実装が push して終わったら、PR が無ければ作る（エージェントが作っていればそれを使う）。作れなければ本人に聞く
    if (stage === 'implementation' && route.includes('implementation')) {
      const hadPr = prKnown;
      const asked = await ensurePr(pullProposal);
      if (asked) return asked;
      // 作ったばかりの PR は、すでに提案の文で作ってある。前からある PR だけ、文を更新する
      if (hadPr) await refreshPr(pullProposal);
    }

    // AI レビュー（10 章）
    if (
      (stage === 'selection' || stage === 'spec' || stage === 'review') &&
      !resumed?.approved
    ) {
      comments = await getComments();
      // 承認は、レビュアーが見たコミットに対するもの。マージの前に、PR の先頭と突き合わせる
      let reviewedHead: string | undefined;
      if (stage === 'review') {
        try {
          reviewedHead = (await git.ticket(['rev-parse', 'HEAD'])).trim();
        } catch (error) {
          log(
            'error',
            `レビューするコミットを記録できませんでした: ${String(error)}`,
          );
          return 'failed';
        }
        // レビュアーの差分の基準を、エージェントが書き換えられるローカルの git だけに任せない
        try {
          const base = await checkReviewBase({
            tracker,
            git,
            gitLock: (fn) => locks.run(`git:${ref.repo}`, fn),
            repo: ref.repo,
            branch,
            baseBranch: config.defaults.base_branch,
            localHead: reviewedHead as string,
            log: (kind, text) => log(kind, text),
          });
          if (base.kind === 'consult')
            return escalate('review_blocked', base.escalation);
          if (base.kind === 'unpushed') {
            // ほかの人が積んだコミットを取り込んで push し直すことになるかもしれない。「マージする」の持ち越しは、これ以降使わない（merge-carryover.ts）
            home.appendJsonl('state/unpushed.jsonl', {
              ticket: id,
              at: new Date().toISOString(),
            } satisfies UnpushedRecord);
            if (unpushedSeen)
              return escalate('review_blocked', base.escalation);
            unpushedSeen = true;
            notes = [
              `作業用のコピーのコミット（${base.local.slice(0, 7)}）が PR の先頭（${base.remote.slice(0, 7)}）と違います。push していないコミットがあれば push してください（force push はしない）。PR の方が進んでいるなら、取り込んでから push してください。`,
            ];
            log(
              'stage',
              `PR と作業用のコピーが違うので${STAGE_LABEL.implementation}に戻ります`,
            );
            const moved = await goTo('implementation');
            if (!moved)
              return escalate(
                'no_route',
                noRouteEscalation(stage, 'implementation'),
              );
            ticket = moved;
            comments = await getComments();
            continue;
          }
          if (base.kind === 'dirty') {
            if (dirtySeen)
              return escalate('review_blocked', dirtyEscalation(base.paths));
            dirtySeen = true;
            notes = [
              ...notes,
              `作業用のコピーに、コミットしていない変更があります。コミットするか、消してください（レビューはコミットしたものを見ます）: ${base.paths.join('、')}`,
            ];
            log(
              'stage',
              `コミットしていない変更があるので${STAGE_LABEL.implementation}に戻ります`,
            );
            const moved = await goTo('implementation');
            if (!moved)
              return escalate(
                'no_route',
                noRouteEscalation(stage, 'implementation'),
              );
            ticket = moved;
            comments = await getComments();
            continue;
          }
        } catch (error) {
          log('error', `レビューの前の確認に失敗しました: ${String(error)}`);
          return 'failed';
        }
      }
      // 指摘の回数は、「レビューが承認しない」の確認に、本人が選択肢を選んで答えたあとの分だけを数える。
      // どんな返信でも数え直すと、選んでいない返信や関係ないコメントで、上限が何度でも使える。
      // 人に回したレビュー（escalate）は、その相談が人の判断なので数えない
      const chosen = chosenFor('disagreement');
      const reset = chosen?.recorded ? chosen.reply : undefined;
      const resetAt = Math.max(
        reset ? comments.findIndex((c) => c.id === reset.id) : -1,
        // 仕様は、本人が spec_approval に答えたか、② ③ をやり直したら、そこから数え直す。
        // 書き直しのたびには数え直さない（それでは revise の往復が上限に届かない）
        stage === 'spec'
          ? Math.max(
              (() => {
                const answered = chosenFor('spec_approval');
                return answered?.recorded
                  ? comments.findIndex((c) => c.id === answered.reply.id)
                  : -1;
              })(),
              comments.findLastIndex(
                (c) =>
                  c.marker?.kind === 'stage' &&
                  (c.marker.attrs.stage === 'solutions' ||
                    c.marker.attrs.stage === 'selection'),
              ),
            )
          : -1,
      );
      const pastRounds = comments.filter(
        (c, idx) =>
          idx > resetAt &&
          c.marker?.kind === 'review' &&
          c.marker.attrs.gate === stage &&
          c.marker.attrs.verdict !== 'approve' &&
          c.marker.attrs.verdict !== 'escalate',
      ).length;
      if (pastRounds >= workflow.review.max_rounds) {
        const last = comments.findLast(
          (c) => c.marker?.kind === 'review' && c.marker.attrs.gate === stage,
        );
        const findings = (last?.body ?? '')
          .replace(/<!--[\s\S]*?-->|<sub>[\s\S]*?<\/sub>/g, '')
          .replace(/^###\s*/m, '')
          .trim();
        // 仕様の disagreement は、選択肢が「実装役の案で進める」で、approvedSpec が承認と見なさない。
        // 選んでも仕様が書き直されるだけで抜けられないので、承認・直し・やめるを選べる spec_approval で聞く
        if (stage === 'spec')
          return escalate(
            'spec_approval',
            specApprovalEscalation(
              `AI レビューが ${pastRounds} 回続けて承認にならず、やり取りの上限に達しました。直近の指摘: ${findings}`,
            ),
          );
        return escalate(
          'disagreement',
          disagreementEscalation(stage, pastRounds, findings),
        );
      }
      log(
        'stage',
        stage === 'selection'
          ? '選んだ案を AI がレビューしています'
          : stage === 'spec'
            ? '仕様を AI がレビューしています'
            : '実装を AI がレビューしています',
      );
      const reviewer = await runAgentAs(
        {
          prompt: reviewerPrompt({
            ticket,
            gate: stage,
            comments,
            workspace,
            baseBranch: config.defaults.base_branch,
            scope,
            spec: stage === 'review' ? specApproved?.spec : undefined,
          }),
          cwd: workspace,
          twinHome: home.dir,
          git: gitAccess,
          auth: deps.auth,
          guard: { ...guardBase, readOnly: true },
          schema: reviewSchema(
            stage,
            stage === 'review' && specApproved !== undefined,
          ) as unknown as Record<string, unknown>,
          maxTurns: 30,
          model: config.claude.model,
          maxBudgetUsd: allowance,
          signal,
          onEvent: onAgentEvent,
        },
        stage,
      );
      record(stage, 'reviewer', reviewer);
      if (!reviewer.ok || !isReviewOutput(reviewer.output, stage)) {
        if (signal.aborted) return 'canceled';
        log(
          'error',
          `レビュアーが失敗しました: ${reviewer.error ?? '出力の形が違います'}`,
        );
        return 'failed';
      }
      // 承認済みの仕様があるときは、受け入れ基準ごとの判定から、本体が判定を決める（モデルの verdict を信じない）。
      // 満たさない、または判定から欠けた基準が 1 つでもあれば、承認は revise に倒し、戻る理由に基準の ID を書く
      let r = reviewer.output;
      let collation: string | undefined;
      if (stage === 'review' && specApproved) {
        const rows = parseAcceptance(r.acceptance, ref.repo);
        collation = collationTable(specApproved.spec, rows);
        const unmet = unmetCriteria(specApproved.spec, rows);
        if (unmet.length)
          r = {
            ...r,
            verdict: r.verdict === 'approve' ? 'revise' : r.verdict,
            findings_markdown: `${r.findings_markdown}\n\n未達の受け入れ基準: ${unmet.join('、')}`,
          };
      }
      const posted = await tracker.comment(
        ref,
        reviewComment(
          stage,
          r,
          pastRounds + 1,
          reviewedHead,
          ref.repo,
          collation,
        ),
      );
      // コメントの印は本人のアカウントで書けるので、承認は、分身の本体が書いたことの記録と突き合わせて読む
      // 承認は、いまある PR の番号にも結びつける（閉じた PR の承認が、同じコミットの別の PR に移らないように）。PR がまだ無いときは結びつけない
      const approvedPr =
        stage === 'review'
          ? (prNumber ??
            (await tracker
              .findBranchPulls(ref.repo, branch)
              .then((ps) => ps.find((p) => p.state === 'open')?.number)
              .catch((error: unknown) => {
                // 番号を結べないまま記録する。assist 以外では、結べていない承認は着地で使われず、本人に聞く
                log(
                  'error',
                  `承認に結びつける PR の番号を読めませんでした: ${String(error)}`,
                );
                return undefined;
              })))
          : undefined;
      home.appendJsonl('state/approvals.jsonl', {
        ticket: id,
        commentId: posted.id,
        gate: stage,
        verdict: r.verdict,
        head: reviewedHead,
        human_review: r.human_review,
        ...(approvedPr !== undefined ? { pr: approvedPr } : {}),
      } satisfies ApprovalRecord);
      // 画面の「PR を見る」だけが読む。公開のコメントにも、相談の文脈にも載せない
      if (stage === 'review')
        saveReviewGroups(home, {
          ticket: id,
          commentId: posted.id,
          head: reviewedHead,
          groups: parseReviewGroups(r.review_groups),
        });
      if (r.verdict === 'escalate') {
        // 仕様は、本人が承認・直し・やめるを選ぶ固定の相談にする（AI が決められないという所見を添える）
        if (stage === 'spec')
          return escalate(
            'spec_approval',
            specApprovalEscalation(r.findings_markdown),
          );
        return escalate(
          'reviewer',
          reviewerEscalation(stage, r.findings_markdown),
        );
      }
      if (r.verdict !== 'approve') {
        // 仕様の revise は、仕様をやり直す（実装に戻すと、承認の前に実装が始まってしまう）
        const to: Stage =
          stage === 'spec'
            ? 'spec'
            : r.verdict === 'reselect' || stage === 'selection'
              ? 'solutions'
              : 'implementation';
        notes = [`AI レビュアーの指摘（${r.verdict}）: ${r.findings_markdown}`];
        log('stage', `レビューの指摘を受けて${STAGE_LABEL[to]}に戻ります`);
        const moved = await goTo(to);
        if (!moved) return escalate('no_route', noRouteEscalation(stage, to));
        ticket = moved;
        comments = await getComments();
        continue;
      }
    }

    const next = nextStage(stage, route);
    if (
      stage === 'report' &&
      next === 'done' &&
      route.includes('implementation')
    ) {
      let landing: LandingResult;
      try {
        // マージは repo ごとに 1 つずつ。マージの直後は、ほかの PR の mergeable やチェックの状態が GitHub 側でまだ古く、
        // 2 つ同時にマージするとベースの上で競合する。merge.verify と依存の入れ直しの間も持つので、同じ repo の着地はその間待つ。
        // コンフリクトを直しに戻ったときは、手放さずに持ち越す（下）。同じ実行の 2 回目の着地は、持っている順番をそのまま使う
        // （もう一度取りに行くと、自分に待って動けなくなる）。順番はいつも land → git の順で取るので、git:<repo> とは行き違わない
        lane.release ??= await locks.acquire(`land:${ref.repo}`, signal);
        // 順番を待つあいだに（ほかの実行のコンフリクトの直しは長い）、本人が書いたことがある。待つ前に読んだ返答と記録で着地すると、取り消しを見ずにマージする。
        // 順番を取ったあとに、コメントと、それに結びつく返答・記録をすべて読み直す
        const fresh = await getComments();
        const current = readLanding(fresh);
        const checkMergeConfig = () => {
          const latest = home.loadConfig();
          if (
            !latest.repos.includes(ref.repo) ||
            latest.autonomy !== config.autonomy ||
            latest.defaults.base_branch !== config.defaults.base_branch
          )
            throw new Error(
              'マージの設定が変わりました。設定を確認して、もう一度実行してください',
            );
        };
        checkMergeConfig();
        landing = await landPullRequest({
          signal,
          checkMergeConfig,
          ref,
          branch,
          baseBranch: config.defaults.base_branch,
          autonomy: config.autonomy,
          workflow,
          workspace,
          owner,
          comments: fresh,
          tracker,
          workspaces,
          gitLock: (fn, stop) => locks.run(`git:${ref.repo}`, fn, stop),
          exec,
          git,
          runSandboxed: (steps, cwd) =>
            runSandboxedScripts(steps, cwd, {
              twinHome: home.dir,
              spawn: deps.sandboxSpawn,
              signal,
            }),
          verifyRoot: home.file('state/verify'),
          conflicts: home.readJsonl<ConflictRecord>('state/conflicts.jsonl'),
          onConflict: (record) =>
            home.appendJsonl('state/conflicts.jsonl', record),
          unpushed: home.readJsonl<UnpushedRecord>('state/unpushed.jsonl'),
          stops: readStops(home, id),
          now: deps.now,
          verified: home.readJsonl<VerifiedRecord>('state/verified.jsonl'),
          onVerified: (record) =>
            home.appendJsonl('state/verified.jsonl', record),
          approvals: home.readJsonl<ApprovalRecord>('state/approvals.jsonl'),
          consultations: current.records.consultations,
          answers: current.records.answers,
          sleep: deps.sleep,
          log: (kind, text) => log(kind, text),
          reply: current.reply,
        });
      } catch (error) {
        if (
          error instanceof LockAbortedError ||
          (signal.aborted &&
            (error === signal.reason ||
              (error instanceof Error && error.name === 'AbortError')))
        ) {
          log('info', '中止しました');
          return 'canceled';
        }
        log('error', `マージの判断に失敗しました: ${String(error)}`);
        return 'failed';
      }
      // 順番を持ち続けるのは、コンフリクトを直しに戻るときだけ。ほかは（本人の指摘で直すときも）、この着地で用が済んだ
      if (!(landing.kind === 'fix' && landing.conflict)) {
        lane.release?.();
        lane.release = undefined;
      }
      if (landing.kind === 'done' && landing.merged) {
        if (!signal.aborted) {
          try {
            await tracker.setStage(ticket, next);
          } catch (error) {
            if (!signal.aborted) throw error;
          }
        }
        log('done', `完了しました（${landing.note}）`);
        return 'done';
      }
      const conflict = landing.kind === 'fix' && landing.conflict;
      if (signal.aborted && !conflict) return 'canceled';
      if (landing.kind === 'consult')
        return escalate(
          landing.reason,
          landing.escalation,
          undefined,
          landing.head ? { head: landing.head } : undefined,
        );
      // CI の結果待ち、またはマージできるかの判定待ち。聞かずに止まり、次の実行が同じ着地を最初から評価する
      if (landing.kind === 'wait')
        return landing.waitFor === 'ci' ? 'waiting_ci' : 'waiting_mergeable';
      if (landing.kind === 'fix' || landing.kind === 'review') {
        const to: Stage = landing.kind === 'fix' ? 'implementation' : 'review';
        notes = [landing.note];
        log('stage', `${STAGE_LABEL[to]}に戻ります`);
        const moved = await goTo(to);
        if (signal.aborted) return 'canceled';
        if (!moved) return escalate('no_route', noRouteEscalation(stage, to));
        ticket = moved;
        comments = await getComments();
        continue;
      }
      landedNote = landing.note;
    }
    ticket = await tracker.setStage(ticket, next);
    comments = await getComments();
  }
  log(
    'info',
    '1 回の実行の上限に達しました。もう一度実行すると続きから進めます',
  );
  return 'paused';
}
