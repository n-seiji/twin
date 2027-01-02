// main・core・renderer で共有する型。

import type { ChatMessage, ChatTurn } from './chat';
import type { RecordedOperation } from './operations';
import type { PermitOffer } from './permit';
import type { TicketPriority } from './priority';
import type { ReplyInterpretation } from './reply';
import type { Definitions, DefinitionsState } from './definitions';
import type { RepoRoutes } from './repo-routes';
import type { ChatProposal } from './route-change';
import type { TicketDiffResult } from './ticket-diff';

/** Claude をどう認証するか */
export type AuthMode = 'subscription' | 'apiKey';

/** 画面に返す認証設定（秘密の値そのものは含めない） */
export interface AuthSettingsView {
  warning?: string;
  mode: AuthMode;
  /** API キーが保存済みか */
  hasApiKey: boolean;
  /** 分身用の GitHub App の秘密鍵が保存済みか */
  hasAgentAppKey: boolean;
  /** macOS のキーチェーンなど、OS の暗号化が使えるか */
  encryptionAvailable: boolean;
}

/** 画面から送る認証設定の更新。値が undefined の項目は変更しない。空文字は削除 */
export interface AuthSettingsUpdate {
  mode?: AuthMode;
  apiKey?: string;
}

/**
 * core に渡す認証情報（main → core のみ。画面には渡さない）。
 * サブスクリプションのログイン情報は Claude Code 自身が保存するので、ここには含めない。
 */
export interface AuthCredentials {
  mode: AuthMode;
  apiKey?: string;
  /** 分身用の GitHub App の秘密鍵（PEM）。トークンを作るためだけに使う */
  agentAppKey?: string;
}

/** Claude のサブスクリプションへのログイン状態（`claude auth status` より） */
export interface ClaudeLoginStatus {
  loggedIn: boolean;
  method?: string;
  email?: string;
  organization?: string;
  subscription?: string;
  /** ログインが切れる日時（ISO 8601） */
  expiresAt?: string;
  error?: string;
}

/** ログインの進み具合（core → main → renderer）。target は 'claude' か MCP サーバーの名前 */
export type LoginEvent = { target: string } & (
  | { type: 'url'; url: string }
  | { type: 'done'; status?: ClaudeLoginStatus }
  | { type: 'failed'; message: string }
);

// ---- MCP（Claude Code の設定を共有する） ----

export type McpStatus =
  | 'connected'
  | 'needs_auth'
  | 'failed'
  | 'pending'
  | 'unknown';

export interface McpServer {
  name: string;
  /** URL かコマンド */
  target: string;
  transport?: string;
  status: McpStatus;
  detail: string;
}

export interface McpAddRequest {
  name: string;
  transport: 'http' | 'sse' | 'stdio';
  url?: string;
  /** stdio のときのコマンド（空白区切り） */
  command?: string;
  /** `Name: value`。API キーなど。Claude Code の設定に渡すだけで、twin は保存しない */
  headers?: string[];
  /** stdio のときの `KEY=value` */
  env?: string[];
}

export type CheckId = 'agent' | 'browser' | 'tools' | 'entire';

export type CheckStatus =
  | 'pending'
  | 'running'
  | 'ok'
  | 'warn'
  | 'fail'
  | 'skipped';

export interface CheckResult {
  id: CheckId;
  title: string;
  status: CheckStatus;
  summary: string;
  details?: Record<string, unknown>;
}

// ---- チケット（仕様書 4 章） ----

export type Stage =
  | 'problem'
  | 'solutions'
  | 'selection'
  | 'spec'
  | 'implementation'
  | 'review'
  | 'report'
  | 'done';

/** 画面と、本人向けの文で使うステージの呼び名（ステージバーと同じ） */
export const STAGE_LABEL: Record<Stage, string> = {
  problem: '課題',
  solutions: '解決策',
  selection: '選択',
  spec: '仕様',
  implementation: '実装',
  review: 'レビュー',
  report: '共有',
  done: '完了',
};

/** 相談の見出し（何を聞かれているか）の最大文字数。ホームの一覧と一覧の行に 1〜2 行で収まる長さ */
export const HEADLINE_MAX = 30;

/** いまの相談の要約。ホームの判断待ちに出す */
export interface TicketAsk {
  /** 何を聞かれているか（相談が無ければ空） */
  headline: string;
  /** おすすめの選択肢の文 */
  recommended?: string;
  /** おすすめが分身の報告に基づくとき 'twin' */
  recommendedBy?: 'twin';
  /** 相談の印（`twin:escalation reason=...`）の reason。何の答えを待っているかの区別に使う */
  reason?: string;
}

/** チケットの種類の id。種類は definitions.yaml で本人が定義する（shared/definitions.ts）。種類ごとに通るステージ（route）が違う（仕様書 4.2） */
export type TicketKind = string;

/** Issue を閉じる理由（GitHub の state_reason）。完了、またはやらない */
export type CloseReason = 'completed' | 'not_planned';

/** Issue は閉じたが、返答待ちの印を外せなかった場合は、その理由も返す。 */
export type CloseResult = Ticket & { labelError?: string };

export interface Ticket {
  /** owner/repo#number */
  id: string;
  repo: string;
  number: number;
  title: string;
  body: string;
  /** Issue を作った人の login */
  author: string;
  url: string;
  state: 'open' | 'closed';
  labels: string[];
  stage: Stage;
  /** 種類のラベル（twin:kind/...）から。無い、または定義に無い種類のラベルなら未判定 */
  kind?: TicketKind;
  /** 通るステージ。一覧では、その repo の WORKFLOW.md の手順（読めなければ既定）。種類が無ければ機能の手順。done で終わる */
  route: Stage[];
  needsHuman: boolean;
  /** 返答待ちで、本人の答えを Issue に投稿済みで、実行がまだ読んでいない相談のコメント id（実行がまだ始まっていない、または失われた）。アプリの記録から */
  answeredConsultation?: number;
  updatedAt: string;
  /** Issue を閉じた時刻（GitHub の closed_at）。開いている間は無い。「今日終わった」の数え方に使う */
  closedAt?: string;
  /** 急ぎ・大事（アプリの記録から）。まだ付いていなければ未設定 */
  priority?: TicketPriority;
}

export interface TicketComment {
  id: number;
  author: string;
  body: string;
  url: string;
  createdAt: string;
  /** 分身が書いたもの（`<!-- twin:... -->` の印がある） */
  byTwin: boolean;
  marker?: { kind: string; attrs: Record<string, string> };
  thumbsUp: number;
  thumbsDown: number;
}

export interface PullRequest {
  repo: string;
  head: string;
  number: number;
  title: string;
  url: string;
  state: 'draft' | 'open' | 'merged' | 'closed';
  body: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  checks: 'passing' | 'failing' | 'pending' | 'none';
  updatedAt: string;
}

/** 「PR を作って続ける」の意味。answer: 相談への答えが「PR を作る」こと。replaces: 相談には答えず、PR を作って先へ進める */
export type OpenPullRequestOffer = 'answer' | 'replaces';

export interface TicketDetail {
  ticket: Ticket;
  comments: TicketComment[];
  /** 作業ブランチ（branchName）を head にした PR。repo をまたいで集める */
  pullRequests: PullRequest[];
  /** PR を読めなかった repo のエラー。他の repo の PR は返す */
  pullRequestErrors: string[];
  /** いまの確認で「許可する」を選べるとき、その中身（見せる全文）。コアの記録から作る。無ければ許可は出せない */
  permit?: PermitOffer;
  /** いまの確認が見せた操作の全文。コアが相談と一緒に残した記録から作る（公開コメントにはコマンドの文字が無い）。記録が無ければ出せない */
  operations?: RecordedOperation[];
  /**
   * 「PR を作って続ける」を出してよいとき、その意味（コアが GitHub と相談の記録から決めた値。相談の文面は読まない）。
   * 実装の段階で本人の返答待ちで、PR が（閉じたものやマージ済みも含めて）無く、GitHub の作業ブランチがベースより先にあるときだけ付く。
   * answer: 相談への答えが「PR を作る」こと（PR を作れなかった確認など）。replaces: 分身が自分で書いた確認で、PR の作成は答えの代わり（相談には答えない）
   */
  canOpenPullRequest?: OpenPullRequestOffer;
  /** 分身が最後に書いた「このチケットは何か」。まだ書いていなければ無い */
  summary?: TicketSummary;
}

/** 要約の最大文字数。書くときの境界（core/ticket-summary.ts）と、描くときの両方で切る */
export const TICKET_SUMMARY_MAX_CHARS = 200;

/** 分身が書いた、チケットが何かの 1〜2 文（14 章 getTicket）。信用できない文なので、画面はテキストとして描画する */
export interface TicketSummary {
  text: string;
  /** 書いたステージ */
  stage: Stage;
  /** 書いた時刻（ISO） */
  at: string;
}

/** config.yaml（仕様書 5.2） */
/**
 * 任せ方（last-blackhole/factory の ADR 0033 を参考）。どこまで本人を待たずに進めるか
 * - assist: ブランチの中の作業まで。PR は出さず、マージもしない（エージェントが PR を出そうとしたら止めて聞く）
 * - supervised: PR（draft）を出すところまで。マージは本人
 * - dark: マージまで。デプロイは本人
 * どの段階でも、デプロイ・課金・データ削除・外部への送信は本人に聞く
 */
export type Autonomy = 'assist' | 'supervised' | 'dark';

export interface TwinConfig {
  repos: string[];
  autonomy: Autonomy;
  defaults: { base_branch: string; branch_prefix: string };
  claude: {
    model?: string;
    monthly_budget_usd: number;
    run_budget_usd: number;
    max_turns: number;
  };
  preview: { port_range: [number, number] };
  /** 分身用の GitHub App。設定すると、エージェントは本人ではなくこの App の権限で GitHub を操作する（秘密鍵は別に保存） */
  agentApp?: { appId: string };
}

export type RunStatus =
  | 'done'
  | 'escalated'
  | 'waiting'
  /** CI の結果待ち。本人の返答待ちではなく、終われば自動で続けられる */
  | 'waiting_ci'
  /** GitHub が PR をマージできるかをまだ判定していない。waiting_ci と同じく、本人の返答待ちではなく、自動で続けられる */
  | 'waiting_mergeable'
  | 'failed'
  | 'budget'
  | 'cost_record'
  | 'canceled'
  | 'paused';

/** 実行の進み具合（core → main → renderer） */
export interface RunEvent {
  ticket: string;
  stage?: Stage;
  kind:
    | 'info'
    | 'stage'
    | 'agent'
    | 'tool'
    | 'denied'
    | 'escalated'
    | 'error'
    | 'done';
  text: string;
  at: string;
}

export interface RunState {
  /** 動いている、または順番を待っている実行。待ちは並びの順（先頭が次に始まる） */
  active: { ticket: string; phase: 'queued' | 'running' }[];
  /** チケットごとの、直近に終わった実行の結果 */
  last: Record<string, RunStatus>;
}

export interface Overview {
  config: TwinConfig;
  home: string;
  spentThisMonthUsd: number | null;
  costError?: string;
  costWarning?: string;
  costFile?: string;
  viewer?: string;
  viewerError?: 'login' | 'unknown';
  viewerPending?: true;
}

/** core が受け付ける RPC（main だけが呼ぶ） */
export interface CoreRpc {
  overview(mode?: 'cached'): Promise<Overview>;
  saveConfig(config: TwinConfig): Promise<Overview>;
  /** 設定の repo それぞれの、種類ごとの手順（読むだけ） */
  repoRoutes(): Promise<RepoRoutes[]>;
  /** 種類の定義（definitions.yaml）。読めないときは使っている定義と警告 */
  definitions(): Promise<DefinitionsState>;
  /** 種類の定義を検証して書く（コメントとキーの順は残る）。誤りは理由つきで投げる */
  saveDefinitions(
    definitions: Definitions,
    version: string | undefined,
  ): Promise<DefinitionsState>;
  /** auth を渡すと、優先度が未設定のチケットを背景で補完する（4.8） */
  listTickets(auth?: AuthCredentials): Promise<Ticket[]>;
  getTicket(id: string, requestId?: string): Promise<TicketDetail>;
  /** 直近 7 日の logs から、そのチケットの実行の記録（最後の 500 件） */
  runLog(id: string): Promise<RunEvent[]>;
  /** 「PR を見る」のための、作業ブランチの変更（ベースとの merge base から）。失敗は例外ではなく、種類つきのエラーで返る */
  ticketDiff(id: string): Promise<TicketDiffResult>;
  /** 「分身に聞く」。読むだけ（道具を渡さない）。質問と履歴は core の境界で検証する */
  askTwin(
    question: string,
    history: ChatTurn[],
    auth: AuthCredentials,
    id: string,
  ): Promise<ChatMessage>;
  /**
   * 本人が打った 1 文の振り分け。読むだけ（道具を渡さない）。answer のときは、送る文ではなく、core が預かった返答の id（interpretationId）を返す。
   * 型と大きさは core の境界で検証する
   */
  interpretReply(
    id: string,
    consultationId: number,
    text: string,
    auth: AuthCredentials,
    /** true なら、モデルを呼ばず、選択肢を選ばない方針として渡す返答にする */
    direction?: boolean,
  ): Promise<ReplyInterpretation>;
  /**
   * 打った文で選んだ返答を送る（interpretReply の answer の interpretationId）。打った文の返答は、answerTicket ではなくこちらで送る。
   * 預かった返答は 1 回だけ、10 分以内に使える。確認が変わっていたり、選択肢が言葉で選べなくなっていたりすれば断る
   */
  sendTypedReply(
    id: string,
    interpretationId: string,
    auth: AuthCredentials,
  ): Promise<RunState>;
  /** 預かった返答を捨てる。無い id でも失敗にしない */
  cancelTypedReply(id: string, interpretationId: string): Promise<void>;
  /** 保存してある会話（新しい 100 件） */
  chatHistory(): Promise<ChatMessage[]>;
  /** カードの「この手順に変える」。カードの id だけを受け取り、書く内容は保存したカードから決める */
  applyRouteProposal(id: string): Promise<ChatProposal>;
  /** カードの「やめる」。何も書かない */
  cancelRouteProposal(id: string): Promise<ChatProposal>;
  createTicket(repo: string, title: string, body: string): Promise<Ticket>;
  adoptTicket(id: string): Promise<Ticket>;
  closeTicket(id: string, reason: CloseReason): Promise<CloseResult>;
  releaseTicket(id: string): Promise<Ticket>;
  setTicketKind(id: string, kind: TicketKind): Promise<Ticket>;
  setTicketPriority(
    id: string,
    key: 'urgent' | 'important',
    on: boolean,
  ): Promise<TicketPriority>;
  runTicket(id: string, auth: AuthCredentials): Promise<RunState>;
  answerTicket(
    id: string,
    text: string,
    auth: AuthCredentials,
    /** 画面が見せていた確認のコメントの id。最新の確認でなければ断る */
    consultationId?: number,
    /** 許可の選択肢を選んだときの、その番号。許可の中身は、コアが止めたときに残した記録から作る */
    permitOption?: number,
  ): Promise<RunState>;
  /** 「PR を作って続ける」。チケットの id だけを受け取り、状態・ブランチ・PR は core が GitHub から確かめる */
  openPullRequestAndContinue(
    id: string,
    auth: AuthCredentials,
  ): Promise<RunState>;
  /** そのチケットの実行を止める（動いていれば中止、順番待ちなら外す） */
  stopRun(id: string): Promise<RunState>;
  runState(): Promise<RunState>;
  listMcp(): Promise<McpServer[]>;
  addMcp(request: McpAddRequest): Promise<McpServer[]>;
  removeMcp(name: string): Promise<McpServer[]>;
  /** 日本語の文を声にする（R-31）。日本語が無い文は null */
  speak(text: string): Promise<Speech | null>;
  /** 16 kHz・モノラルの音を文字にする（R-33）。聞き取れなければ空の文字列 */
  transcribe(samples: Int16Array): Promise<string>;
}

/** 声の音（モノラル、-1〜1 の波形） */
export interface Speech {
  samples: Float32Array;
  sampleRate: number;
}

export type CoreRpcMethod = keyof CoreRpc;

/** main → core */
export type CoreRequest =
  | RunChecksRequest
  | { type: 'rpc'; requestId: string; method: CoreRpcMethod; params: unknown[] }
  | { type: 'loginStatus'; requestId: string }
  | { type: 'loginStart'; mcp?: string }
  | { type: 'loginCode'; code: string }
  | { type: 'loginCancel' }
  | { type: 'logout'; requestId: string };

export type RunChecksRequest = {
  type: 'runChecks';
  requestId: string;
  only?: CheckId[];
  auth: AuthCredentials;
  /** 画面内ブラウザに Playwright が接続するための CDP のアドレス（例: http://127.0.0.1:9222） */
  cdpEndpoint?: string;
  /** プレビュー欄に表示しているページのタイトル。Playwright がページを見分けるのに使う */
  previewTitle: string;
};

/** core → main */
export type CoreEvent =
  | { type: 'ready' }
  | { type: 'checkUpdate'; requestId: string; result: CheckResult }
  | { type: 'checksDone'; requestId: string; results: CheckResult[] }
  | { type: 'loginStatus'; requestId: string; status: ClaudeLoginStatus }
  | { type: 'login'; event: LoginEvent }
  | {
      type: 'rpcResult';
      requestId: string;
      ok: boolean;
      value?: unknown;
      error?: string;
    }
  | { type: 'run'; event: RunEvent }
  | { type: 'runState'; state: RunState }
  | { type: 'chatPreview'; id: string; text: string }
  | { type: 'mergeAsk'; requestId: string; reason: string }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string };

/** 窓を閉じただけでは core は立ち上がり直さない（Mac ではアプリが残る）ので、終了してもらう */
export const CORE_STOPPED =
  '裏側の処理が止まりました。twin を終了して、もう一度開いてください';

/** preload が renderer に公開する API */
export interface TwinApi {
  onCoreStopped(listener: (message: string) => void): () => void;
  getAuthSettings(): Promise<AuthSettingsView>;
  updateAuthSettings(update: AuthSettingsUpdate): Promise<AuthSettingsView>;
  /** ファイル選択で、分身用の GitHub App の秘密鍵（.pem）を読み込んで保存する。選ばなかったときは undefined。鍵は画面に戻らない */
  loadAgentAppKey(): Promise<AuthSettingsView | undefined>;
  clearAgentAppKey(): Promise<AuthSettingsView>;
  runChecks(only?: CheckId[]): Promise<CheckResult[]>;
  onCheckUpdate(listener: (result: CheckResult) => void): () => void;
  /** Claude のサブスクリプションへのログイン状態 */
  getLoginStatus(): Promise<ClaudeLoginStatus>;
  /** ブラウザでのログインを始める。進み具合は onLoginEvent に届く */
  startLogin(): Promise<void>;
  /** ブラウザに表示されたコードを渡す（自動で戻れなかったとき） */
  submitLoginCode(code: string): Promise<void>;
  cancelLogin(): Promise<void>;
  logout(): Promise<ClaudeLoginStatus>;
  onLoginEvent(listener: (event: LoginEvent) => void): () => void;
  /** ログインの URL をブラウザで開く（自動で開かなかったとき） */
  openLoginUrl(url: string): Promise<void>;

  // ---- チケット ----
  overview(mode?: 'cached'): Promise<Overview>;
  saveConfig(config: TwinConfig): Promise<Overview>;
  /** 設定の repo それぞれの、種類ごとの手順（「手順と任せ方」の画面用） */
  repoRoutes(): Promise<RepoRoutes[]>;
  /** 種類の定義（definitions.yaml）。読めないときは使っている定義と警告 */
  definitions(): Promise<DefinitionsState>;
  /** 種類の定義を検証して書く（コメントとキーの順は残る）。誤りは理由つきで投げる */
  saveDefinitions(
    definitions: Definitions,
    version: string | undefined,
  ): Promise<DefinitionsState>;
  listTickets(): Promise<Ticket[]>;
  /** マージの相談なら、詳細を待たずにコメントの reason を onMerge で知らせる（並び順にだけ使う） */
  getTicket(
    id: string,
    onMerge?: (reason: string) => void,
  ): Promise<TicketDetail>;
  /** 再起動後も実行の記録を見せるため、logs から読み戻す */
  runLog(id: string): Promise<RunEvent[]>;
  /** 「PR を見る」のための、作業ブランチの変更。失敗は例外ではなく、種類つきのエラーで返る。中身はエージェントが書いたコードそのまま */
  ticketDiff(id: string): Promise<TicketDiffResult>;
  /** 「分身に聞く」。会話のこれまでのやり取りを添えて送る。答えは文字として返るだけで、何も実行しない */
  askTwin(
    question: string,
    history: ChatTurn[],
    onPreview: (text: string) => void,
  ): Promise<ChatMessage>;
  /** 本人が打った 1 文の振り分け。読むだけで、何も送らない（仕様書 11.3 章）。direction が true なら、モデルを呼ばず、選択肢を選ばない方針として渡す返答にする */
  interpretReply(
    id: string,
    consultationId: number,
    text: string,
    direction?: boolean,
  ): Promise<ReplyInterpretation>;
  /** 打った文で選んだ返答を送る。interpretReply の answer の interpretationId だけを渡す */
  sendTypedReply(id: string, interpretationId: string): Promise<RunState>;
  /** 預かった返答を捨てる */
  cancelTypedReply(id: string, interpretationId: string): Promise<void>;
  chatHistory(): Promise<ChatMessage[]>;
  /** 手順の変更のカードの「この手順に変える」。ベースブランチの WORKFLOW.md の routes を 1 つ、本人の名前でコミットする */
  applyRouteProposal(id: string): Promise<ChatProposal>;
  /** カードの「やめる」 */
  cancelRouteProposal(id: string): Promise<ChatProposal>;
  createTicket(repo: string, title: string, body: string): Promise<Ticket>;
  adoptTicket(id: string): Promise<Ticket>;
  /** 理由（完了、またはやらない）をつけて Issue を閉じ、相談の印を外す。実行中・順番待ちのチケットは不可 */
  closeTicket(id: string, reason: CloseReason): Promise<CloseResult>;
  /** 任せるのをやめる。`twin` と `twin:*` のラベルを外す。Issue は開いたまま。実行中・順番待ちのチケットは不可 */
  releaseTicket(id: string): Promise<Ticket>;
  /** 種類を変える（実行中のチケットは不可）。手順がそれに合わせて変わる */
  setTicketKind(id: string, kind: TicketKind): Promise<Ticket>;
  /** 急ぎ・大事を本人の判断として変える。分身は、あとから書き換えない */
  setTicketPriority(
    id: string,
    key: 'urgent' | 'important',
    on: boolean,
  ): Promise<TicketPriority>;
  runTicket(id: string): Promise<RunState>;
  answerTicket(
    id: string,
    text: string,
    consultationId?: number,
    permitOption?: number,
  ): Promise<RunState>;
  /** 実装の段階で返答待ちのチケットに、分身の本体が draft の PR を作って、続きを進める */
  openPullRequestAndContinue(id: string): Promise<RunState>;
  /** そのチケットの実行を止める（動いていれば中止、順番待ちなら外す） */
  stopRun(id: string): Promise<RunState>;
  runState(): Promise<RunState>;
  onRunEvent(listener: (event: RunEvent) => void): () => void;
  onRunState(listener: (state: RunState) => void): () => void;
  /** GitHub の URL をブラウザで開く */
  openGitHub(url: string): Promise<void>;

  // ---- MCP ----
  listMcp(): Promise<McpServer[]>;
  addMcp(request: McpAddRequest): Promise<McpServer[]>;
  removeMcp(name: string): Promise<McpServer[]>;
  /** MCP サーバーにブラウザでログインする。進み具合は onLoginEvent（target が名前）に届く */
  loginMcp(name: string): Promise<void>;
  /** 日本語の文を声にする（この Mac の中で作る）。日本語が無い文は null */
  speak(text: string): Promise<Speech | null>;
  /** 16 kHz・モノラルの音を文字にする（この Mac の中で。音は外へ送らない）。聞き取れなければ空の文字列 */
  transcribe(samples: Int16Array): Promise<string>;
}

export const PREVIEW_TITLE = 'twin-preview-fixture';
