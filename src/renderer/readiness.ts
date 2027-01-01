import type { AuthMode, CheckResult, Overview } from '../shared/types';

export function activeAuthMode(
  mode: AuthMode,
  loggedIn: boolean,
): AuthMode | undefined {
  return mode === 'subscription' && !loggedIn ? undefined : mode;
}

export type OverviewResult = Overview | { error: string };

/** 初回の準備ができているか。直近のツール確認と、設定・gh のログインから、最初の問題を 1 文で返す */
export function readinessProblem(
  checks: CheckResult[],
  overview: OverviewResult | null,
): string | undefined {
  if (overview && 'error' in overview) return overview.error;
  const tools = checks.find((c) => c.id === 'tools');
  if (tools?.status === 'fail')
    return `必要なツールが見つかりません: ${tools.summary.replace(/^見つからない:\s*/, '')}。`;
  if (!overview)
    return '設定を確認できませんでした。「GitHub から読み直す」で再試行してください。';
  if (!overview.config.repos.length)
    return '「手順と任せ方」の「扱うリポジトリ」に owner/repo を追加してください。';
  if (overview.viewerError === 'login')
    return 'ターミナルで gh auth login を実行し、「GitHub から読み直す」を押してください。';
  if (!overview.viewer && !overview.viewerPending)
    return 'gh のログイン状態を確認できませんでした。「GitHub から読み直す」で再試行してください。';
  return undefined;
}
