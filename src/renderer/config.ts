import type { Overview } from '../shared/types';
import { clear, el, errorText } from './dom';

const usd = (n: number): string =>
  `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** 設定（config.yaml）: 扱うリポジトリ、予算、モデル */
export function mountConfig(
  section: HTMLElement,
  overviewText: HTMLElement,
): void {
  const repos = el('textarea', {
    rows: '4',
    placeholder: 'owner/repo（1 行に 1 つ）',
  });
  const budget = el('input', { type: 'number', min: '1', step: '1' });
  const runBudget = el('input', { type: 'number', min: '0.5', step: '0.5' });
  const autonomy = el(
    'select',
    {},
    el(
      'option',
      { value: 'assist' },
      'Assist: ブランチの中の作業まで（PR を出す前に聞く）',
    ),
    el(
      'option',
      { value: 'supervised' },
      'Supervised: draft の PR まで（マージは本人）',
    ),
    el('option', { value: 'dark' }, 'Dark: マージまで（デプロイは本人）'),
  );
  const model = el('input', {
    type: 'text',
    placeholder: '空欄なら Claude Code の既定',
  });
  const status = el('span', { class: 'muted' });
  const home = el('p', { class: 'muted' });

  const render = (o: Overview) => {
    repos.value = o.config.repos.join('\n');
    budget.value = String(o.config.claude.monthly_budget_usd);
    runBudget.value = String(o.config.claude.run_budget_usd);
    autonomy.value = o.config.autonomy;
    model.value = o.config.claude.model ?? '';
    home.textContent = `データの置き場所: ${o.home}`;
    overviewText.textContent = [
      o.viewer ? `@${o.viewer}` : 'gh 未ログイン',
      `今月 ${usd(o.spentThisMonthUsd)} / ${usd(o.config.claude.monthly_budget_usd)}`,
    ].join(' ・ ');
  };

  let current: Overview | undefined;
  const save = async () => {
    if (!current) return;
    status.textContent = '保存中…';
    try {
      const config = structuredClone(current.config);
      config.repos = repos.value
        .split(/[\s,]+/)
        .map((r) => r.trim())
        .filter(Boolean);
      config.claude.monthly_budget_usd =
        Number(budget.value) || config.claude.monthly_budget_usd;
      config.claude.run_budget_usd =
        Number(runBudget.value) || config.claude.run_budget_usd;
      config.autonomy = autonomy.value as typeof config.autonomy;
      config.claude.model = model.value.trim() || undefined;
      current = await window.twin.saveConfig(config);
      render(current);
      status.textContent = '保存しました';
      window.dispatchEvent(new CustomEvent('twin:config'));
    } catch (error) {
      status.textContent = `保存できませんでした: ${errorText(error)}`;
    }
  };

  clear(
    section,
    el('h2', {}, '分身の設定'),
    el('label', { class: 'field' }, el('span', {}, '扱うリポジトリ'), repos),
    el(
      'p',
      { class: 'muted' },
      'ここに書いたリポジトリの Issue だけを扱います。リポジトリは ghq で clone し、hop で worktree を作って作業します',
    ),
    el('label', { class: 'field' }, el('span', {}, '任せ方'), autonomy),
    el(
      'p',
      { class: 'muted' },
      'どの段階でも、デプロイ・課金・データの削除・外部への送信は本人に聞きます',
    ),
    el(
      'div',
      { class: 'row' },
      el(
        'label',
        { class: 'field' },
        el('span', {}, '月の予算（USD）'),
        budget,
      ),
      el(
        'label',
        { class: 'field' },
        el('span', {}, '1 回の実行の予算（USD）'),
        runBudget,
      ),
    ),
    el('label', { class: 'field' }, el('span', {}, 'モデル'), model),
    el(
      'div',
      { class: 'row' },
      el('button', { type: 'button', onclick: () => void save() }, '保存'),
      status,
    ),
    home,
  );

  void window.twin
    .overview()
    .then((o) => {
      current = o;
      render(o);
    })
    .catch((error: unknown) => (status.textContent = errorText(error)));
}
