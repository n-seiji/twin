// main・core・renderer で共有する型。

/** Claude をどう認証するか */
export type AuthMode = 'subscription' | 'apiKey';

/** 画面に返す認証設定（秘密の値そのものは含めない） */
export interface AuthSettingsView {
  mode: AuthMode;
  /** API キーが保存済みか */
  hasApiKey: boolean;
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

/** ログインの進み具合（core → main → renderer） */
export type LoginEvent =
  | { type: 'url'; url: string }
  | { type: 'done'; status: ClaudeLoginStatus }
  | { type: 'failed'; message: string };

export type CheckId = 'agent' | 'browser' | 'tools' | 'entire';

export type CheckStatus = 'pending' | 'running' | 'ok' | 'warn' | 'fail' | 'skipped';

export interface CheckResult {
  id: CheckId;
  title: string;
  status: CheckStatus;
  summary: string;
  details?: Record<string, unknown>;
}

/** main → core */
export type CoreRequest =
  | RunChecksRequest
  | { type: 'loginStatus'; requestId: string }
  | { type: 'loginStart' }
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
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string };

/** preload が renderer に公開する API */
export interface TwinApi {
  getAuthSettings(): Promise<AuthSettingsView>;
  updateAuthSettings(update: AuthSettingsUpdate): Promise<AuthSettingsView>;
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
}

/** 左側（チケット・設定・確認結果）の幅。右側の残りがプレビュー欄 */
export const SIDEBAR_WIDTH = 440;

export const PREVIEW_TITLE = 'twin-preview-fixture';
