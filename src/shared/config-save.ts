import type { TwinConfig } from './types';

export const REPO = /^[\w.-]+\/[\w.-]+$/;

/** 保存する設定を確かめる。画面と core の両方で使う（読み込みは、手で直した config.yaml のために寛容なまま） */
export const validateConfigSave = ({ repos, claude }: TwinConfig): void => {
  const wrong = repos.find((r) => r.trim() && !REPO.test(r.trim()));
  if (wrong !== undefined)
    throw new Error(
      `扱うリポジトリの「${wrong.trim()}」を owner/repo の形に直してください`,
    );
  const { monthly_budget_usd: monthly, run_budget_usd: run } = claude;
  if (!Number.isFinite(monthly) || monthly < 0)
    throw new Error('1 か月の上限には 0 以上の数値を入力してください');
  if (!Number.isFinite(run) || run <= 0)
    throw new Error('1 回の実行の上限には 0 より大きい数値を入力してください');
};
