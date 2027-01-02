import { randomUUID } from 'node:crypto';
import { isFileError } from './atomic-file';
import {
  findKind,
  type Definitions,
  type DefinitionsState,
} from '../shared/definitions';
import {
  type AuthCredentials,
  type CloseReason,
  type CloseResult,
  type CoreRpc,
  type Speech,
  type McpAddRequest,
  type McpServer,
  type Overview,
  type RunEvent,
  type RunState,
  type RunStatus,
  type Ticket,
  type TicketDetail,
  type TicketKind,
  type TwinConfig,
} from '../shared/types';
import type { TicketDiffResult } from '../shared/ticket-diff';
import {
  belongsToTicket,
  branchName,
  parseTicketId,
  ticketId,
  type TicketRef,
  NOT_OWNER_ISSUE,
} from './domain';
import type { ChatMessage } from '../shared/chat';
import {
  parseReplyRequest,
  parseTypedReplyRequest,
  type ReplyInterpretation,
} from '../shared/reply';
import { currentEscalation, parseEscalation } from '../shared/escalation';
import { askGroupOf } from '../shared/ask-group';
import type { ChatProposal } from '../shared/route-change';
import { askTwin } from './chat';
import { DefinitionsStore } from './definitions';
import { readRepoRoutes } from './chat-routes';
import { TicketRoutes } from './ticket-routes';
import type { TicketPriority } from '../shared/priority';
import {
  attachAnswered,
  lastAnswerStart,
  recordPosted,
  recordStarted,
  recordStopped,
  startedForAnswer,
} from './ticket-answered';
import {
  attachPriorities,
  recordOwnerPriority,
  storedPriorities,
} from './ticket-priority';
import type { RepoRoutes } from '../shared/repo-routes';
import { loadChat } from './chat-store';
import { PriorityBackfill } from './priority-backfill';
import { ModelLock } from './readonly-model';
import { interpretReply, recheckTypedReply } from './reply-routing';
import { TypedReplyStore, type TypedReply } from './typed-replies';
import type { runAgent } from './agent';
import { buildAgentEnv } from './env';
import { addMcp, listMcp, removeMcp } from './mcp';
import { ConfigError, type TwinHome } from './home';
import {
  lastTrustedEscalation,
  type AnswerRecord,
  type ConsultationRecord,
} from './landing';
import {
  armGrant,
  createGrant,
  expireGrants,
  permitOfferFor,
  recordedOperationsFor,
  readGrants,
  trustedDenial,
  sha256Hex,
  type DenialRecord,
} from './grants';
import { mintAgentToken } from './agent-identity';
import { costStatus } from './costs';
import { runTicket, type OrchestratorDeps } from './orchestrator';
import { KeyedLock, LockAbortedError } from './keyed-lock';
import { SandboxAbortedError } from './sandboxed-command';
import {
  ensurePullRequestWithRetry,
  plainGitHubError,
  pullCreators,
  recoverOffer,
  recoveredReply,
} from './pull-request';
import { PERMIT_OPTION_TEXT } from '../shared/permit';
import { redact } from './redact';
import { applyProposal, cancelProposal } from './route-apply';
import { readRunLog } from './run-log';
import {
  recoverAsk,
  storedReviewGroups,
  storedTicketSummary,
} from './ticket-stored';
import { computeTicketDiff } from './ticket-diff';
import { Tracker, ghCli, ghNeedsLogin } from './tracker';
import { execTool, Workspaces } from './workspace';

/** 同時に動かすチケットの数。ほかは順番を待つ（Claude の利用枠と CPU・メモリが、これ以上は見合わない） */
export const MAX_PARALLEL_RUNS = 3;

/**
 * 実行の名簿の 1 行。
 * preparing: 本人の返答の投稿や PR の作成の途中（まだ順番には入らない）、queued: 始められるが空きを待っている
 */
interface RunEntry {
  abort: AbortController;
  phase: 'preparing' | 'queued' | 'running';
  start?: () => void;
  /** この実行が答えている相談のコメント id（返答の投稿から始めたもの。止めた記録に残す） */
  consultation?: number;
}

/**
 * コアの操作をまとめたもの。Electron に依存しない（将来 CLI からも使う）。
 * クライアント（画面）はこれを経由してだけ操作する。
 */
export class TwinService implements CoreRpc {
  private readonly tracker: Tracker;
  private readonly workspaces: Workspaces;
  /** チケットごとの実行。並びは順番待ちの順（先に始められるようになったものが先） */
  private readonly runs = new Map<string, RunEntry>();
  private last: RunState['last'] = {};
  /** アプリを開いてから、自動で始め直した「チケット@相談」。同じ相談を、死に続ける実行のために毎回始め直さない */
  private readonly restarted = new Set<string>();
  private readonly postedWithoutStart = new Map<
    string,
    { consultation: number; digest: string }
  >();
  private readonly blockedRestarts = new Set<string>();
  /** 同じ repo の共有クローンへの git 操作と、マージを、チケットをまたいで 1 つずつにする */
  private readonly locks = new KeyedLock();
  /** 読むだけのモデル呼び出し（分身に聞く、返答の振り分け）を、同時に 1 つにする */
  private readonly modelLock = new ModelLock();
  /** 打った文の振り分けが決めた、送れる返答（画面には id だけを返す） */
  private readonly typedReplies = new TypedReplyStore();
  /** 優先度が未設定のチケットに、一覧の読み込みのあとで背景で付ける（4.8） */
  private readonly priorityBackfill: PriorityBackfill;
  /** 手順の変更の適用ややめるを、1 つずつ順に動かすための列（同じカードの読み書きが重ならないように） */
  private routeQueue: Promise<unknown> = Promise.resolve();
  private readonly ticketRoutes: TicketRoutes;
  private readonly definitionsStore: DefinitionsStore;
  private readonly agent?: typeof runAgent;
  private readonly voice?: { speak(text: string): Promise<Speech | null> };
  private readonly listener?: {
    transcribe(samples: Int16Array): Promise<string>;
  };
  /** テスト用に差し替えられる、チケットの実行のエージェントと外部コマンド */
  private readonly runDeps: Partial<
    Pick<
      OrchestratorDeps,
      'agent' | 'exec' | 'mintAgentToken' | 'ghFor' | 'sleep'
    >
  >;

  constructor(
    private readonly home: TwinHome,
    private readonly hooks: {
      onRunEvent(e: RunEvent): void;
      onRunState(s: RunState): void;
      onChatPreview?(id: string, text: string): void;
      onMergeAsk?(requestId: string, reason: string): void;
    },
    deps?: {
      tracker?: Tracker;
      workspaces?: Workspaces;
      /** テスト用に差し替えられる、「分身に聞く」のエージェント */
      agent?: typeof runAgent;
      /** 声（R-31）。無ければ speak は断る */
      voice?: { speak(text: string): Promise<Speech | null> };
      /** 声の入力（R-33）。無ければ transcribe は断る */
      listener?: { transcribe(samples: Int16Array): Promise<string> };
      run?: Partial<
        Pick<
          OrchestratorDeps,
          'agent' | 'exec' | 'mintAgentToken' | 'ghFor' | 'sleep'
        >
      >;
    },
  ) {
    home.ensure();
    this.agent = deps?.agent;
    this.voice = deps?.voice;
    this.listener = deps?.listener;
    this.runDeps = deps?.run ?? {};
    this.definitionsStore = new DefinitionsStore(home);
    const kinds = () => this.definitionsStore.state().definitions.kinds;
    this.tracker = deps?.tracker ?? new Tracker(ghCli(), kinds);
    this.ticketRoutes = new TicketRoutes(this.tracker, home, undefined, kinds);
    this.workspaces = deps?.workspaces ?? new Workspaces();
    this.priorityBackfill = new PriorityBackfill({
      home,
      agent: deps?.agent,
      // 画面は実行の状態の通知で一覧を読み直す。優先度が付いたことも、同じ通知で知らせる
      onRecorded: () => hooks.onRunState(this.state()),
    });
  }

  async overview(mode?: 'cached'): Promise<Overview> {
    const config = this.home.loadConfig();
    const local = {
      config,
      home: this.home.dir,
      ...costStatus(this.home, new Date(), config.claude),
    };
    const viewer = this.tracker.cachedViewer;
    if (viewer) return { ...local, viewer };
    if (mode === 'cached') return { ...local, viewerPending: true };
    try {
      return { ...local, viewer: await this.tracker.viewer() };
    } catch (error) {
      const viewerError = ghNeedsLogin(error) ? 'login' : 'unknown';
      if (viewerError === 'unknown')
        console.error(
          'GitHub の本人確認に失敗しました',
          redact(error instanceof Error ? error.message : String(error)),
        );
      return { ...local, viewerError };
    }
  }

  async saveConfig(config: TwinConfig): Promise<Overview> {
    this.home.saveConfig(config);
    return this.overview('cached');
  }

  /** 手順の画面用。「分身に聞く」の材料と同じ読み方。読めない repo があっても、ほかは読む */
  async repoRoutes(): Promise<RepoRoutes[]> {
    const { repos, defaults } = this.home.loadConfig();
    return readRepoRoutes(
      this.tracker,
      repos,
      defaults.base_branch,
      this.definitionsStore.state().definitions.kinds,
    );
  }

  /** 種類の定義（definitions.yaml）。読めないときは、使っている定義と警告 */
  async definitions(): Promise<DefinitionsState> {
    return this.definitionsStore.state();
  }

  /** 種類の定義を検証して書く。誤りと、読んだあとのファイルの変更は理由つきで投げる（画面から来た値は、ここで初めて信じる） */
  async saveDefinitions(
    definitions: Definitions,
    version: string | undefined,
  ): Promise<DefinitionsState> {
    return this.definitionsStore.save(definitions, version);
  }

  /** auth を渡すと、優先度が未設定のチケットを背景で補完する（一覧は待たせず、失敗しても返す） */
  async listTickets(auth?: AuthCredentials): Promise<Ticket[]> {
    const { repos, defaults } = this.home.loadConfig();
    const tickets = attachAnswered(
      this.home,
      attachPriorities(
        this.home,
        await this.ticketRoutes.apply(
          this.tracker.listTickets(repos),
          repos,
          defaults.base_branch,
        ),
      ),
      this.postedWithoutStart,
    );
    if (auth)
      void this.priorityBackfill.run(
        tickets,
        this.definitionsStore.state().definitions.priority,
        auth,
      );
    if (auth) await this.restartLostRuns(tickets, auth);
    return tickets;
  }

  /**
   * 本人がアプリで答えたのに、実行が始まらなかった・失われた（アプリを閉じた、順番待ちのまま終わった、実行が答えを読む前に死んだ）チケットを、
   * 本人の手を借りずに、通常の始め方（空きが無ければ順番待ち）で始める。
   * 始める条件は、返答の投稿のあとに新しいコードが書いた started（その相談の id つき）が最後の印であること（startedForAnswer）。
   * 印が無い答え（更新前のもの、印のファイルを失ったもの）は、止めたものかもしれないので始めない。手で始めた実行も始め直さない。
   * 閉じたチケットと完了の駅のチケット（画面に出ない）、このアプリを開いてからもう 1 回始め直した相談（死に続ける実行を 60 秒ごとに始めない）も始めない。
   * 一覧を返すことを優先し、失敗は記録に残すだけで投げない
   */
  private async restartLostRuns(
    tickets: Ticket[],
    auth: AuthCredentials,
  ): Promise<void> {
    for (const t of tickets) {
      const consultation = t.answeredConsultation;
      if (
        consultation === undefined ||
        t.state === 'closed' ||
        t.stage === 'done'
      )
        continue;
      const mark = `${t.id}@${consultation}`;
      if (this.restarted.has(mark)) continue;
      try {
        const ref = this.ref(t.id);
        this.assertRepo(ref.repo);
        const key = ticketId(ref);
        if (
          this.blockedRestarts.has(key) ||
          this.runs.has(key) ||
          !startedForAnswer(this.home, key, consultation)
        )
          continue;
        this.restarted.add(mark);
        let reserved: RunEntry | undefined;
        await this.prepareRun(ref, auth, (entry) => {
          entry.consultation = consultation;
          reserved = entry;
        });
        if (this.runs.get(key) !== reserved) continue;
        this.reportRecovery(
          key,
          '本人の返答が実行に渡っていないので、自動で続きを始めます',
        );
      } catch (error) {
        if (error instanceof ConfigError) throw error;
        this.reportRecovery(
          t.id,
          `本人の返答のあとの実行を始め直せません: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  async getTicket(id: string, requestId?: string): Promise<TicketDetail> {
    if (
      requestId !== undefined &&
      (typeof requestId !== 'string' || !requestId || requestId.length > 64)
    )
      throw new Error('相談の読み取りの ID が正しくありません');
    const ref = this.ref(id);
    this.assertRepo(ref.repo);
    const { repos, defaults } = this.home.loadConfig();
    const [ticket, comments, prs, owner] = await Promise.all([
      this.ticketRoutes
        .apply(
          this.tracker.getTicket(ref).then((t) => [t]),
          [ref.repo],
          defaults.base_branch,
        )
        .then(
          ([t]) =>
            attachAnswered(
              this.home,
              attachPriorities(this.home, [t as Ticket]),
              this.postedWithoutStart,
            )[0] as Ticket,
        ),
      this.tracker.getComments(ref).then((comments) => {
        // 先に知らせるのは並びを決めるための種類だけ。許可や選択肢は詳細が揃ってから決める。
        if (requestId) {
          const reason = currentEscalation(comments)?.marker?.attrs.reason;
          if (reason && askGroupOf(reason) === 'merge')
            this.hooks.onMergeAsk?.(requestId, reason);
        }
        return comments;
      }),
      this.tracker.listPullRequests(
        repos,
        branchName(ref, defaults.branch_prefix),
        'display',
      ),
      this.tracker.viewer(),
    ]);
    // 許可の有無と見せる全文は、コアの記録から決める（コメントの文面は使わない）
    const current = ticket.needsHuman
      ? comments.findLast(
          (c) => c.author === owner && c.marker?.kind === 'escalation',
        )
      : undefined;
    const permit = current
      ? permitOfferFor(this.home, id, current, owner)
      : undefined;
    const operations = current
      ? recordedOperationsFor(this.home, id, current, owner)
      : undefined;
    const pullRequests = prs.pullRequests.filter((pr) =>
      belongsToTicket(pr, ref),
    );
    // 「PR を作って続ける」を出すか: 実装の段階で本人の返答待ちで、相談の記録が「PR を作ること」を答えにできる種類で（recoverOffer）、
    // この作業ブランチの PR が（閉じたもの、マージ済みも含めて）無く、GitHub の作業ブランチがベースより先にあるとき
    const recover = recoverOffer(
      ticket,
      owner,
      recoverAsk(this.home, id, current, owner),
    );
    const canOpenPullRequest =
      'offer' in recover &&
      !prs.errors.length &&
      !pullRequests.length &&
      (await this.tracker
        .branchAhead(
          ref.repo,
          defaults.base_branch,
          branchName(ref, defaults.branch_prefix),
        )
        .then((a) => a.exists && a.ahead > 0)
        .catch(() => false))
        ? recover.offer
        : undefined;
    const summary = storedTicketSummary(this.home, id, (t, x) =>
      this.logInfo(t, x),
    );
    return {
      ticket,
      comments,
      pullRequests,
      pullRequestErrors: prs.errors,
      ...(permit ? { permit } : {}),
      ...(operations ? { operations } : {}),
      ...(canOpenPullRequest ? { canOpenPullRequest } : {}),
      ...(summary ? { summary } : {}),
    };
  }

  /**
   * 「PR を作って続ける」。実装の段階で本人の返答待ちのチケットに、分身の本体が draft の PR を作り（orchestrator の実装の終わりと同じ手順）、
   * 作れたら、本人の返答として PR を知らせて続ける。受け取るのはチケットの id だけで、チケットの状態、いまの相談の種類、作業ブランチ、PR は、
   * すべて GitHub と core の記録から確かめる。
   * このチケットの枠を先に取り、PR を作る間も、返答を送って実行が始まる（または順番を待つ）まで持ち続ける
   * （二重に押しても、PR の作成と実行が交ざらない。枠を空けて取り直す間に、別の操作が入ることもない）
   */
  async openPullRequestAndContinue(
    id: string,
    auth: AuthCredentials,
  ): Promise<RunState> {
    const ref = this.ref(id);
    this.assertRepo(ref.repo);
    return this.prepareRun(ref, auth, async (entry, key) => {
      const answer = await this.openPullRequest(
        id,
        ref,
        auth,
        entry.abort.signal,
      );
      if (entry.abort.signal.aborted) return;
      await this.answer(ref, key, entry, answer.text, answer.consultationId);
    });
  }

  /** 枠を持ったまま、条件を確かめて PR を作る。作れたら、本人の返答として書く文と、答える相談の id を返す */
  private async openPullRequest(
    id: string,
    ref: TicketRef,
    auth: AuthCredentials,
    signal: AbortSignal,
  ): Promise<{ text: string; consultationId: number }> {
    const config = this.home.loadConfig();
    const [ticket, comments, owner] = await Promise.all([
      this.tracker.getTicket(ref),
      this.tracker.getComments(ref),
      this.tracker.viewer(),
    ]);
    const asked = comments.findLast(
      (c) => c.author === owner && c.marker?.kind === 'escalation',
    );
    const recover = recoverOffer(
      ticket,
      owner,
      recoverAsk(this.home, id, asked, owner),
    );
    if ('blocker' in recover)
      throw new Error(`PR を作って続けられません: ${recover.blocker}`);
    if (!asked)
      throw new Error(
        'PR を作って続けられません: 本人への確認が見つかりません',
      );
    const secrets = [auth.apiKey].filter((v): v is string => Boolean(v));
    // 秘密の登録は Tracker ごと。共有の Tracker に登録すると、同時に PR を作る別のチケットの登録を上書きする
    const tracker = this.tracker.withKinds(
      this.definitionsStore.state().definitions.kinds,
      signal,
    );
    tracker.setSecrets(secrets);
    const result = await ensurePullRequestWithRetry(
      {
        tracker,
        repo: ref.repo,
        branch: branchName(ref, config.defaults.branch_prefix),
        baseBranch: config.defaults.base_branch,
        ticket: {
          number: ticket.number,
          title: ticket.title,
          kind: ticket.kind,
        },
        secrets,
        creators: pullCreators({
          owner: tracker,
          signal,
          appId: config.agentApp?.appId,
          agentAppKey: auth.agentAppKey,
          repo: ref.repo,
          mint: this.runDeps.mintAgentToken ?? mintAgentToken,
          ghFor:
            this.runDeps.ghFor ??
            ((token) => ghCli({ ...process.env, GH_TOKEN: token })),
          onToken: (token) => {
            secrets.push(token);
            tracker.setSecrets(secrets);
          },
        }),
      },
      this.runDeps.sleep,
    );
    switch (result.kind) {
      case 'exists':
        throw new Error(
          `PR はすでにあります（#${result.number}）。返答して、続きを進めてください`,
        );
      case 'closed':
        throw new Error(
          `この作業ブランチの PR #${result.number} は閉じられています。新しい PR は作りません（再オープンするか、方針を書いて答えてください）`,
        );
      case 'merged':
        throw new Error(
          `この作業ブランチの PR #${result.number} はマージ済みです。PR は作りません`,
        );
      case 'no_branch':
        throw new Error('作業ブランチが GitHub に無いので、PR は作れません');
      case 'not_ahead':
        throw new Error(
          '作業ブランチにベースより先のコミットが無いので、PR は作れません',
        );
      case 'failed':
        throw new Error(
          `PR を作れませんでした: ${plainGitHubError(result.error, secrets)}`,
        );
      case 'created':
        this.logInfo(
          id,
          `draft の PR #${result.number} を作りました（${
            result.identity === 'agent'
              ? '分身用の GitHub App の身元'
              : `本人の gh の身元。${result.fallback ?? '分身用の GitHub App が設定されていないため'}`
          }）: ${result.url}`,
        );
        return {
          text: recoveredReply(result.number, result.url),
          consultationId: asked.id,
        };
    }
  }

  /** 画面を開き直したあとに実行の記録を見せるため、logs から読み戻す（直近 7 日、最後の 500 件） */
  async runLog(id: string): Promise<RunEvent[]> {
    const ref = this.ref(id);
    this.assertRepo(ref.repo);
    return readRunLog(this.home, id);
  }

  /**
   * 「PR を見る」のための差分。チケットの id だけを受け取り、ブランチとベースは設定とチケットの番号から決める。
   * 返す中身はエージェントが書いたコードそのままなので、画面はテキストとして描画する
   */
  async ticketDiff(id: string): Promise<TicketDiffResult> {
    const ref = this.ref(id);
    this.assertRepo(ref.repo);
    const { defaults } = this.home.loadConfig();
    return computeTicketDiff({
      workspaces: this.workspaces,
      exec: this.runDeps.exec ?? execTool,
      repo: ref.repo,
      branch: branchName(ref, defaults.branch_prefix),
      baseBranch: defaults.base_branch,
      stored: storedReviewGroups(this.home, id, (t, x) => this.logInfo(t, x)),
    });
  }

  async createTicket(
    repo: string,
    title: string,
    body: string,
  ): Promise<Ticket> {
    this.assertRepo(repo);
    if (!title.trim()) throw new Error('課題のタイトルを入力してください');
    return this.tracker.createTicket(repo, title.trim(), body.trim());
  }

  async adoptTicket(id: string): Promise<Ticket> {
    const ref = this.ref(id);
    this.assertRepo(ref.repo);
    const [ticket, owner] = await Promise.all([
      this.tracker.getTicket(ref),
      this.tracker.viewer(),
    ]);
    if (ticket.author !== owner) throw new Error(NOT_OWNER_ISSUE);
    return this.tracker.adopt(ref);
  }

  /** 閉じる・任せるのをやめるは、止まりかけの実行がステージのラベルを書き戻しうるので、実行中と順番待ちには触らない */
  private assertIdle(id: string, key: string): void {
    if (this.runs.has(key))
      throw new Error(`${id} は実行中か順番待ちです。先に止めてください`);
  }

  /** 理由をつけて Issue を閉じる。相談の印も外す */
  async closeTicket(id: string, reason: CloseReason): Promise<CloseResult> {
    if (reason !== 'completed' && reason !== 'not_planned')
      throw new Error(`知らない理由です: ${String(reason)}`);
    const ref = this.ref(id);
    this.assertRepo(ref.repo);
    this.assertIdle(id, ticketId(ref));
    return this.tracker.closeIssue(ref, reason);
  }

  /** 分身に任せるのをやめる（`twin` と `twin:*` のラベルを外す）。Issue は開いたまま */
  async releaseTicket(id: string): Promise<Ticket> {
    const ref = this.ref(id);
    this.assertRepo(ref.repo);
    this.assertIdle(id, ticketId(ref));
    return this.tracker.release(ref);
  }

  /** 種類を変える。実行中のチケットは、実行が種類のラベルを読み書きしているので触らない */
  async setTicketKind(id: string, kind: TicketKind): Promise<Ticket> {
    if (!findKind(this.definitionsStore.state().definitions.kinds, kind))
      throw new Error(`知らない種類です: ${String(kind)}`);
    const ref = this.ref(id);
    this.assertRepo(ref.repo);
    if (this.runs.has(ticketId(ref)))
      throw new Error(`${id} は実行中か順番待ちなので、種類は変えられません`);
    return this.tracker.setKind(ref, kind, 'owner');
  }

  /**
   * 優先度（急ぎ・大事）を本人の判断として記録する。アプリの記録だけを書き、GitHub には触れない。
   * 本人が付けたものは、分身が後から書き換えない
   */
  async setTicketPriority(
    id: string,
    key: 'urgent' | 'important',
    on: boolean,
  ): Promise<TicketPriority> {
    const ref = this.ref(id);
    this.assertRepo(ref.repo);
    if (key !== 'urgent' && key !== 'important')
      throw new Error('変える優先度は「急ぎ」か「大事」を指定してください');
    if (typeof on !== 'boolean')
      throw new Error('優先度には true か false を指定してください');
    const ticket = ticketId(ref);
    const current = storedPriorities(this.home)[ticket] ?? {
      urgent: false,
      important: false,
    };
    return recordOwnerPriority(this.home, ticket, { ...current, [key]: on });
  }

  async runTicket(id: string, auth: AuthCredentials): Promise<RunState> {
    const ref = this.ref(id);
    this.assertRepo(ref.repo);
    return this.prepareRun(ref, auth, (_, key) => {
      recordStarted(this.home, key);
      this.blockedRestarts.delete(key);
    });
  }

  private async prepareRun(
    ref: TicketRef,
    auth: AuthCredentials,
    prepare: (entry: RunEntry, key: string) => void | Promise<void>,
  ): Promise<RunState> {
    const key = ticketId(ref);
    this.assertNotActive(key);
    const entry: RunEntry = {
      abort: new AbortController(),
      phase: 'preparing',
    };
    this.runs.set(key, entry);
    try {
      const pending = prepare(entry, key);
      if (pending) await pending;
      if (entry.abort.signal.aborted) {
        this.finish(key, 'canceled');
      } else {
        entry.start = () => {
          void this.execute(ref, key, entry, auth).finally(() =>
            this.release(key, entry),
          );
        };
        entry.phase = 'queued';
        this.runs.delete(key);
        this.runs.set(key, entry);
        this.pump();
      }
    } catch (error) {
      const { signal } = entry.abort;
      if (!signal.aborted) throw error;
      this.finish(key, 'canceled');
      if (error !== signal.reason) throw error;
    } finally {
      if (entry.phase === 'preparing') this.release(key, entry);
    }
    return this.state();
  }

  private release(key: string, entry: RunEntry): void {
    if (this.runs.get(key) !== entry) return;
    this.runs.delete(key);
    this.pump();
  }

  /** 空きの数だけ、順番待ちの先頭から始める。後続がなくても、枠を返した結果を一度だけ知らせる */
  private pump(): void {
    let running = [...this.runs.values()].filter(
      (e) => e.phase === 'running',
    ).length;
    for (const entry of this.runs.values()) {
      if (running >= MAX_PARALLEL_RUNS) break;
      if (entry.phase !== 'queued') continue;
      entry.phase = 'running';
      entry.start?.();
      running++;
    }
    this.notifyRuns();
  }

  private notifyRuns(): void {
    try {
      this.hooks.onRunState(this.state());
    } catch {
      // 通知先が閉じても、投稿や停止の成否は変わらない。
      console.error('実行の状態を画面に通知できませんでした');
    }
  }

  /** 終わった結果を残す */
  private finish(key: string, status: RunStatus): void {
    this.last = { ...this.last, [key]: status };
  }

  private recordRunError(id: string, error: unknown): void {
    const event: RunEvent = {
      ticket: id,
      kind: 'error',
      text: redact(error instanceof Error ? error.message : String(error)),
      at: new Date().toISOString(),
    };
    // 画面に知らせられない、空き容量不足でログに書けない、のどちらでも、もう片方には残し、実行の枠は返す。
    for (const record of [
      () => this.hooks.onRunEvent(event),
      () =>
        this.home.appendJsonl(`logs/${event.at.slice(0, 10)}.jsonl`, {
          ticket: id,
          event: 'error',
          text: event.text,
          at: event.at,
        }),
    ])
      try {
        record();
      } catch (cause) {
        console.error(
          '[twin] 実行の失敗を記録に残せませんでした',
          redact(String(cause)),
        );
      }
  }

  private async execute(
    ref: TicketRef,
    id: string,
    entry: RunEntry,
    auth: AuthCredentials,
  ): Promise<void> {
    try {
      const status = await runTicket(ref, {
        tracker: this.tracker,
        workspaces: this.workspaces,
        home: this.home,
        auth,
        signal: entry.abort.signal,
        emit: (e) => this.hooks.onRunEvent(e),
        definitions: this.definitionsStore.state().definitions,
        locks: this.locks,
        ...this.runDeps,
      });
      this.finish(
        id,
        entry.abort.signal.aborted &&
          (status === 'waiting_ci' || status === 'waiting_mergeable')
          ? 'canceled'
          : status,
      );
    } catch (error) {
      const canceled = entry.abort.signal.aborted;
      this.finish(id, canceled ? 'canceled' : 'failed');
      this.expireAfterFailure(id, 'run_ended');
      if (
        canceled &&
        (error instanceof LockAbortedError ||
          error instanceof SandboxAbortedError)
      )
        return;
      this.recordRunError(id, error);
    }
  }

  /**
   * 本人の返答を Issue のコメントとして書き、続けて実行する。
   * 印（twin:...）を付けないのは、Issue に直接書いた返信と同じに見せて、既存の判定（humanRepliesAfterEscalation）をそのまま使うため
   */
  async answerTicket(
    id: string,
    text: string,
    auth: AuthCredentials,
    consultationId?: number,
    /** 許可の選択肢を選んだときの、その番号（許可の中身は、コアの記録から作る。画面が送った値は使わない） */
    permitOption?: number,
  ): Promise<RunState> {
    if (!text.trim()) throw new Error('返答を入力してください');
    const ref = this.ref(id);
    this.assertRepo(ref.repo);
    return this.prepareRun(ref, auth, (entry, key) =>
      this.answer(ref, key, entry, text, consultationId, permitOption),
    );
  }

  /**
   * 枠を取ったあとの返答の投稿。返答は順番待ちでも、すぐ投稿して記録する
   * （待っている間も、確認は消え、返答は失われない。投稿したあとに止められても、返答は GitHub に残り、続きを進めるで拾われる）。
   * 投稿する前に止められたら例外にし、画面が本人の文を入力に戻せるようにする
   */
  private async answer(
    ref: TicketRef,
    id: string,
    entry: RunEntry,
    input: string | TypedReply,
    consultationId?: number,
    permitOption?: number,
  ): Promise<void> {
    const answer = (typeof input === 'string' ? input : input.text).trim();
    let grantId: string | undefined;
    let posted = false;
    try {
      // 本人がアプリで答えたことの記録。マージの許可は、この記録にある返答だけが持つ（GitHub に直接書いた返答は、エージェントにも書ける）
      const { comments, owner } =
        typeof input === 'string'
          ? {
              comments: await this.tracker.getComments(ref),
              owner: await this.tracker.viewer(),
            }
          : await recheckTypedReply(
              { tracker: this.tracker, home: this.home },
              ref,
              input,
            );
      // 画面が見せた確認が、いまの最新でなければ、古い確認への答えになる（別の確認が出たあとに、前の画面から答えた場合など）
      const latest = comments.findLast(
        (c) => c.author === owner && c.marker?.kind === 'escalation',
      );
      if (consultationId !== undefined && latest?.id !== consultationId)
        throw new Error(
          '答えようとした確認より新しい確認が出ています。画面を開き直して、新しい確認に答えてください',
        );
      const previous = this.postedWithoutStart.get(id);
      if (latest && previous?.consultation === latest.id) {
        if (previous.digest !== sha256Hex(answer))
          throw new Error(
            '前の答えは投稿済みです。変えるなら「続きを進める」のあとで答えてください。',
          );
        entry.abort.abort();
        this.reportRecovery(
          id,
          '返答は投稿済みです。再送は不要です。「続きを進める」を押してください。',
        );
        return;
      }
      // 許可: 止めた時点の入力を残したコアの記録がある確認にだけ、その番号の選択肢で許可できる。返答の文もコアが決める
      let denial: DenialRecord | undefined;
      if (permitOption !== undefined) {
        denial = trustedDenial(this.home, id, latest, owner);
        if (
          !denial ||
          consultationId === undefined ||
          denial.commentId !== consultationId ||
          denial.permitOption !== permitOption
        )
          throw new Error(
            'この確認には、許可して実行できる操作の記録がありません（古い確認や、別の Mac で出した確認です）。「この操作なしで続ける」を選ぶか、方針を書いてください',
          );
        // 許可は 1 つの確認につき 1 回だけ。作ったあとの状態（使った、失効した、失敗した）にかかわらず、同じ確認への 2 回目は断る
        if (
          readGrants(this.home).some(
            (g) =>
              g.ticket === id &&
              g.escalationId === denial!.escalationId &&
              g.commentId === denial!.commentId,
          )
        )
          throw new Error(
            'この確認には、すでに許可を出しています（許可は 1 つの確認につき 1 回だけです）。同じ操作をもう一度通したいときは、分身がまた止まって新しい確認が出るのを待ってください',
          );
        // 許可は、いま本人の返答待ちの確認にだけ出せる（返答待ちでなくなった確認への許可は、前の答えの再送）
        if (!(await this.tracker.getTicket(ref)).needsHuman)
          throw new Error(
            'このチケットは、いま本人の返答待ちではありません。画面を開き直してください',
          );
        if (answer !== `${permitOption}. ${PERMIT_OPTION_TEXT}`)
          throw new Error(
            '許可には補足を付けられません（許可するのは、見せた操作だけです）。補足を消して、もう一度送ってください',
          );
      }
      // コメントと本人の照合中に設定が読めなくなったら、許可や返答の記録を変える前に止める。
      this.assertRepo(ref.repo);
      // 投稿の前に止められていたら、何も書かない（許可も、作ったり失効させたりしない）
      entry.abort.signal.throwIfAborted();
      // 新しい答えは、前の確認への許可を置き換える
      expireGrants(this.home, id, 'superseded', (t) => this.logInfo(id, t));
      if (denial) {
        grantId = createGrant(this.home, denial).id;
        this.logInfo(
          id,
          `許可を作りました（確認 ${denial.escalationId}、操作 ${denial.calls.length} 件: ${[...new Set(denial.calls.map((c) => c.tool))].join('、')}）`,
        );
      }
      const escalation = lastTrustedEscalation(comments, owner, {
        ticket: id,
        consultations: this.home.readJsonl<ConsultationRecord>(
          'state/consultations.jsonl',
        ),
        answers: [],
      });
      // コメントの id は投稿のあとでしか分からない。投稿で落ちて id の記録が残らなくても、返答を読めるように、先に途中の記録を書く
      const pendingId = randomUUID();
      // 選んだ選択肢の番号は、いまの確認の選択肢の行（「N. 文」）に、答えが一致したときだけ記録する（文の一部を探すのではない）
      const option = escalation
        ? parseEscalation(escalation.body).options.find(
            (o) =>
              answer === `${o.number}. ${o.text}` ||
              answer.startsWith(`${o.number}. ${o.text}\n`),
          )?.number
        : undefined;
      entry.consultation = escalation?.id;
      const consultation = escalation
        ? {
            consultationCommentId: escalation.id,
            ...(option !== undefined ? { option } : {}),
          }
        : {};
      this.home.appendJsonl('state/answers.jsonl', {
        ticket: id,
        pendingId,
        requireCommentId: true,
        text: redact(answer),
        at: new Date().toISOString(),
        ...consultation,
      } satisfies AnswerRecord);
      const comment = await this.tracker.comment(
        ref,
        answer,
        entry.abort.signal,
      );
      posted = true;
      this.home.appendJsonl('state/answers.jsonl', {
        ticket: id,
        commentId: comment.id,
        pendingId,
        ...consultation,
      } satisfies AnswerRecord);
      if (grantId) {
        if (entry.abort.signal.aborted)
          this.expireAfterFailure(id, 'answer_failed');
        else armGrant(this.home, grantId, comment.id);
      }
    } catch (error) {
      if (grantId) this.expireAfterFailure(id, 'answer_failed');
      if (!posted) {
        // 正常に返すと、画面は答え終えたものとして、本人の文を捨てて相談を隠す
        if (error === entry.abort.signal.reason)
          throw new Error('中止したので、返答は投稿していません');
        throw error;
      }
      entry.abort.abort();
      this.blockedRestarts.add(id);
      if (entry.consultation !== undefined) {
        this.postedWithoutStart.set(id, {
          consultation: entry.consultation,
          digest: sha256Hex(answer),
        });
        try {
          recordPosted(this.home, id, entry.consultation);
        } catch {
          // 記録先がどちらも書けない間も、投稿済みの相談を再表示しない。
        }
      }
      this.reportRecovery(
        id,
        `返答は投稿済みです。再送は不要です。返答や許可の記録を保存できませんでした。「続きを進める」を押してください（${error instanceof Error ? error.message : String(error)}）`,
      );
      return;
    }
    if (entry.abort.signal.aborted) return;
    try {
      recordStarted(this.home, id, entry.consultation);
      this.blockedRestarts.delete(id);
    } catch (error) {
      this.blockedRestarts.add(id);
      this.reportRecovery(
        id,
        `返答は投稿済みです。再送は不要です。続きを進めますが、自動再開の印を保存できませんでした（${error instanceof Error ? error.message : String(error)}）`,
      );
    }
  }

  private reportRecovery(id: string, text: string): void {
    try {
      this.logInfo(id, text);
    } catch {
      // 一覧の取得や投稿済みの返答を、ログの失敗でやり直させない
    }
  }

  private expireAfterFailure(
    id: string,
    reason: 'answer_failed' | 'run_ended',
  ): void {
    try {
      expireGrants(this.home, id, reason, (t) => this.logInfo(id, t));
    } catch {
      // 許可の記録を読めなくても、元の失敗を伝える
    }
  }

  private assertNotActive(key: string): void {
    if (this.runs.has(key))
      throw new Error(`${key} はすでに実行中か、順番を待っています`);
  }

  /** 実行の記録（画面とログ）に、1 行足す。許可の作成と失効など、実行の外で起きることに使う。秘密は伏せる */
  private logInfo(ticket: string, text: string): void {
    const event: RunEvent = {
      ticket,
      kind: 'info',
      text: redact(text),
      at: new Date().toISOString(),
    };
    this.hooks.onRunEvent(event);
    try {
      this.home.appendJsonl(`logs/${event.at.slice(0, 10)}.jsonl`, {
        ticket,
        event: 'info',
        text: event.text,
        at: event.at,
      });
    } catch (error) {
      if (!isFileError(error)) throw error;
      // 画面には知らせてある。記録に残せないだけで、返答の投稿や PR の作成を失敗にしない
      console.error('[twin] お知らせを記録できませんでした', error);
    }
  }

  /** 保存してある「分身に聞く」の会話（新しい 100 件） */
  async chatHistory(): Promise<ChatMessage[]> {
    return loadChat(this.home);
  }

  /**
   * 「分身に聞く」。読むだけで、実行も承認もマージもしない。実行中でも聞ける（実行の枠は使わない）。
   * 質問と履歴の検証は askTwin の中（RPC の境界）
   */
  async askTwin(
    question: unknown,
    history: unknown,
    auth: AuthCredentials,
    id?: string,
  ): Promise<ChatMessage> {
    if (id !== undefined && (typeof id !== 'string' || !id || id.length > 64))
      throw new Error('質問の ID が正しくありません');
    return this.modelLock.run(() =>
      askTwin(
        {
          tracker: this.tracker,
          home: this.home,
          auth,
          onPreview: id
            ? (text) => this.hooks.onChatPreview?.(id, text)
            : undefined,
          active: this.state().active,
          agent: this.agent,
          kinds: this.definitionsStore.state().definitions.kinds,
        },
        question,
        history,
      ),
    );
  }

  /**
   * 本人が打った 1 文の振り分け（答え・あとで・質問・手順の変更・分からない）。読むだけで、何も送らず、実行も承認もマージもしない。
   * 送るのは、本人が内容を確かめたあとの answerTicket（返された text と consultationId をそのまま渡せる）。
   * 型と大きさは、ここ（RPC の境界）で確かめる
   */
  async interpretReply(
    id: unknown,
    consultationId: unknown,
    text: unknown,
    auth: AuthCredentials,
    direction?: unknown,
  ): Promise<ReplyInterpretation> {
    const req = parseReplyRequest(id, consultationId, text, direction);
    const ref = this.ref(req.ticket);
    this.assertRepo(ref.repo);
    return interpretReply(
      {
        tracker: this.tracker,
        home: this.home,
        auth,
        agent: this.agent,
        lock: this.modelLock,
        typedReplies: this.typedReplies,
      },
      ref,
      req,
    );
  }

  /**
   * 打った文で選んだ返答を送る。本人が interpretReply の結果（受け取った内容）を確かめたあとに呼ぶ。
   * 打った文の返答は、画面が文を渡す answerTicket ではなく、必ずこちらから送る（画面が書き換えられない文だけを送る）。
   * 送る文は、interpretReply が core に預けたもの。預かった id は、推測できず、10 分で切れ、1 回しか使えない。
   * 送る前に、確認がまだ同じ返答待ちで、その選択肢が言葉で選べることを、読み直して確かめる（許可の番号は付けない）。
   * ボタンで選ぶ答えは、これまでどおり answerTicket
   */
  async sendTypedReply(
    id: unknown,
    interpretationId: unknown,
    auth: AuthCredentials,
  ): Promise<RunState> {
    const req = parseTypedReplyRequest(id, interpretationId);
    const ref = this.ref(req.ticket);
    this.assertRepo(ref.repo);
    // 実行中か順番待ちなら、預かった返答を使い切らずに断る（実行が終われば、同じ返答をまた送れる）
    const key = ticketId(ref);
    this.assertNotActive(key);
    const reply = this.typedReplies.take(req.interpretationId, key);
    if (!reply.text.trim()) throw new Error('返答を入力してください');
    return this.prepareRun(ref, auth, (entry) =>
      this.answer(ref, key, entry, reply, reply.consultationId),
    );
  }

  /** 打った文で選んだ返答の取り消し。預かった返答を捨てる（無い id でも失敗にしない） */
  async cancelTypedReply(
    id: unknown,
    interpretationId: unknown,
  ): Promise<void> {
    const req = parseTypedReplyRequest(id, interpretationId);
    const ref = this.ref(req.ticket);
    this.typedReplies.discard(req.interpretationId, ticketId(ref));
  }

  /**
   * 「分身に聞く」のカード「この手順に変える」。受け取るのはカードの id だけで、書く内容は会話に保存したカードから決める。
   * 書くのは、そのカードの repo のベースブランチの WORKFLOW.md の routes.<kind> だけ（route-apply.ts）
   */
  async applyRouteProposal(id: string): Promise<ChatProposal> {
    return this.serializeRoute(() =>
      applyProposal(
        {
          tracker: this.tracker,
          home: this.home,
          loadKinds: () => this.definitionsStore.state().definitions.kinds,
        },
        id,
      ),
    );
  }

  /** カードの「やめる」。何も書かない。適用と同じ列に並ぶので、適用の途中のカードをやめたことにしたり、適用の結果を上書きしたりしない */
  async cancelRouteProposal(id: string): Promise<ChatProposal> {
    return this.serializeRoute(async () => cancelProposal(this.home, id));
  }

  private serializeRoute<T>(task: () => Promise<T>): Promise<T> {
    const run = this.routeQueue.then(task);
    this.routeQueue = run.catch(() => undefined);
    return run;
  }

  /**
   * そのチケットの実行を止める。動いていれば中止（結果は実行の終わりで決まる）、始まっていなければ名簿から外す。
   * 外したものに送り済みの返答は、GitHub に残っている。チケットは返答待ちのままなので、「続きを進める」で、その返答から続けられる
   */
  async stopRun(id: string): Promise<RunState> {
    const ref = this.ref(id);
    // 起動済みの処理を止めるだけなので、設定が読めないときも名簿から止められる。
    const key = ticketId(ref);
    const entry = this.runs.get(key);
    entry?.abort.abort();
    this.blockedRestarts.add(key);
    const waiting =
      this.last[key] === 'waiting_ci' || this.last[key] === 'waiting_mergeable';
    if (waiting || entry?.phase === 'queued') this.finish(key, 'canceled');
    const consultation = entry?.consultation ?? lastAnswerStart(this.home, key);
    try {
      if (entry || consultation !== undefined)
        recordStopped(this.home, key, consultation);
    } catch (error) {
      const warning =
        consultation === undefined
          ? ''
          : 'アプリの再起動後に自動で再開することがあります。';
      throw new Error(
        `中止を受け付けましたが、停止の記録を保存できませんでした。${warning}（${redact(error instanceof Error ? error.message : String(error))}）`,
        { cause: error },
      );
    } finally {
      if (entry?.phase === 'queued') this.release(key, entry);
      else if (waiting) this.notifyRuns();
    }
    return this.state();
  }

  async runState(): Promise<RunState> {
    return this.state();
  }

  private state(): RunState {
    return {
      // 返答の投稿や PR の作成の途中は、本人の操作が実行に入っているところなので、動いているものとして見せる
      active: [...this.runs].map(([ticket, e]) => ({
        ticket,
        phase: e.phase === 'queued' ? 'queued' : 'running',
      })),
      last: this.last,
    };
  }

  async listMcp(): Promise<McpServer[]> {
    return listMcp(buildAgentEnv({ mode: 'subscription' }));
  }

  async addMcp(request: McpAddRequest): Promise<McpServer[]> {
    await addMcp(buildAgentEnv({ mode: 'subscription' }), request);
    return this.listMcp().catch(() => {
      throw new Error('MCP を追加しましたが、一覧を取得できませんでした');
    });
  }

  async removeMcp(name: string): Promise<McpServer[]> {
    await removeMcp(buildAgentEnv({ mode: 'subscription' }), name);
    return this.listMcp();
  }

  async speak(text: string): Promise<Speech | null> {
    if (!this.voice) throw new Error('声は使えません');
    return this.voice.speak(text);
  }

  async transcribe(samples: Int16Array): Promise<string> {
    if (!this.listener) throw new Error('声の入力は使えません');
    return this.listener.transcribe(samples);
  }

  private ref(id: string) {
    const ref = parseTicketId(id);
    if (!ref)
      throw new Error(
        `チケットの形式が違います: ${id}（owner/repo#123 か Issue の URL）`,
      );
    return ref;
  }

  private assertRepo(repo: string): void {
    if (!this.home.loadConfig().repos.includes(repo))
      throw new Error(`${repo} は設定の repos にありません`);
  }
}
