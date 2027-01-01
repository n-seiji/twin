/**
 * エージェントの失敗の理由を、本人が読める文にする。
 * SDK は上限や失敗を内部の名前（error_max_budget_usd など）で返し、そのままでは何が起きたか分からない。
 * 名前の一致で分岐する所（max_turns の確認など）があるので、runAgent の結果は変えず、見せるときだけ直す
 */
const SDK_ERRORS: Readonly<Record<string, string>> = {
  error_max_budget_usd: '費用の上限に達したので、途中で止めました',
  error_max_turns: 'やり取りの回数の上限に達したので、途中で止めました',
  error_max_structured_output_retries:
    '答えを決まった形で書けませんでした（やり直しの上限に達しました）',
  error_during_execution: 'エラーが起きて止まりました',
};

/** 知らない文は、そのまま返す */
export const agentErrorText = (error: string): string =>
  SDK_ERRORS[error] ?? (error || '原因不明');

/** 実行役とレビュアーの失敗の理由。費用の上限は設定の値（月と 1 回）で決まるので、変えられることを添える */
export const stageErrorText = (error = '出力の形が違います'): string =>
  error === 'error_max_budget_usd'
    ? agentErrorText(error) + '。上限は設定で変えられます'
    : agentErrorText(error);
