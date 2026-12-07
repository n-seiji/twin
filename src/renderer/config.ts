import type { Overview } from '../shared/types';
import { AUTONOMY_OPTIONS } from './autonomy';
import { agentAppSection } from './agent-app';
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
    ...AUTONOMY_OPTIONS.map((o) => el('option', { value: o.value }, o.label)),
  );
  const autonomyCaveat = el('p', { class: 'muted' });
  const showCaveat = () => {
    autonomyCaveat.textContent =
      AUTONOMY_OPTIONS.find((o) => o.value === autonomy.value)?.caveat ?? '';
  };
  autonomy.addEventListener('change', showCaveat);
  const model = el('input', {
    type: 'text',
    placeholder: '空欄なら Claude Code の既定',
  });
  const agentApp = agentAppSection();
  const status = el('span', { class: 'muted' });
  const home = el('p', { class: 'muted' });

  const render = (o: Overview) => {
    repos.value = o.config.repos.join('\n');
    budget.value = String(o.config.claude.monthly_budget_usd);
    runBudget.value = String(o.config.claude.run_budget_usd);
    autonomy.value = o.config.autonomy;
    showCaveat();
    model.value = o.config.claude.model ?? '';
    agentApp.appId.value = o.config.agentApp?.appId ?? '';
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
      const appId = agentApp.appId.value.trim();
      config.agentApp = appId ? { appId } : undefined;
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
      'ここに書いた GitHub のリポジトリ（owner/repo）の Issue だけを扱います。分身は作業用のコピーをこの Mac に作って進めるので、元のリポジトリの作業中のファイルには触りません',
    ),
    el('label', { class: 'field' }, el('span', {}, '任せ方'), autonomy),
    autonomyCaveat,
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
        el('span', {}, '1 か月の上限（USD）'),
        budget,
      ),
      el(
        'label',
        { class: 'field' },
        el('span', {}, '1 回の実行の上限（USD）'),
        runBudget,
      ),
    ),
    el(
      'p',
      { class: 'muted' },
      '1 回の実行の上限は、分身が 1 回の実行にかけてよい費用です。超えたら止まります。1 か月の上限は、その月に使える合計で、達すると新しい実行を始めません。',
    ),
    el('label', { class: 'field' }, el('span', {}, 'モデル'), model),
    agentApp.node,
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
