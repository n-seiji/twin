import type { AuthMode, CheckResult, Overview } from '../shared/types';

export function activeAuthMode(
  mode: AuthMode,
  loggedIn: boolean,
): AuthMode | undefined {
  return mode === 'subscription' && !loggedIn ? undefined : mode;
}

/** 初回の準備ができているか。起動時に自動で確かめる安い確認（tools）と、設定・gh のログインから、最初の問題を 1 文で返す */
export function readinessProblem(
  checks: CheckResult[],
  overview: Overview,
): string | undefined {
  const tools = checks.find((c) => c.id === 'tools');
  if (tools?.status === 'fail')
    return `必要なツールが見つかりません: ${tools.summary.replace(/^見つからない:\s*/, '')}。`;
  if (overview.config.repos.length === 0)
    return '分身に任せるリポジトリがまだ設定されていません。';
  if (!overview.viewer)
    return 'gh（GitHub CLI）にログインしていないため、Issue を読めません。';
  return undefined;
}
