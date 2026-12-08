import type { Overview } from '../shared/types';
import { ALWAYS_ASK, AUTONOMY_OPTIONS, autonomyMeaning } from './autonomy';
import { agentAppSection } from './agent-app';
import { clear, el, errorText } from './dom';

const usd = (n: number): string =>
  `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** 保存しましたの文を残しておく時間 */
const SAVED_SHOWN_MS = 4000;

/** 設定の画面の、設定（config.yaml）の部分が入る場所。上から並べる順に、任せ方、費用とモデル、リポジトリ、GitHub App */
export interface ConfigSlots {
  delegation: HTMLElement;
  budget: HTMLElement;
  repos: HTMLElement;
  agentApp: HTMLElement;
  /** データの置き場所の 1 行 */
  home: HTMLElement;
  /** 保存の帯。変更があるときだけ出る */
  bar: HTMLElement;
}

/**
 * 設定（config.yaml）: 任せ方、予算、モデル、扱うリポジトリ、GitHub App の ID。
 * 欄は 1 度だけ作って使い回す（読み直しで、打ちかけの値を消さない）。保存は 1 つで、変更があるあいだだけ帯が出る
 */
export function mountConfig(
  slots: ConfigSlots,
  overviewText: HTMLElement,
): void {
  const repos = el('textarea', {
    rows: '4',
    placeholder: 'owner/repo',
    'aria-label': '扱うリポジトリ',
  });
  const budget = el('input', { type: 'number', min: '1', step: '1' });
  const runBudget = el('input', { type: 'number', min: '0.5', step: '0.5' });
  const autonomy = el(
    'select',
    { 'aria-label': '任せ方' },
    ...AUTONOMY_OPTIONS.map((o) => el('option', { value: o.value }, o.label)),
  );
  const meaning = el('p', { class: 'deleg-meaning' });
  const caveat = el('p', { class: 'muted' });
  const showMeaning = () => {
    const level = autonomy.value as Overview['config']['autonomy'];
    meaning.textContent = autonomyMeaning(level);
    caveat.textContent =
      AUTONOMY_OPTIONS.find((o) => o.value === level)?.caveat ?? '';
  };
  const model = el('input', {
    type: 'text',
    placeholder: '空欄なら Claude Code の既定',
  });
  const agentApp = agentAppSection();
  const status = el('span', { class: 'muted' });
  const saveButton = el('button', { type: 'button' }, '保存');
  const home = slots.home;

  const values = () =>
    JSON.stringify([
      repos.value,
      budget.value,
      runBudget.value,
      autonomy.value,
      model.value,
      agentApp.appId.value,
    ]);
  // 最後に読んだか保存した値。いまの欄の値と違うあいだが「保存していない変更」
  let saved = '';
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  const showBar = () => {
    slots.bar.hidden = !status.textContent;
  };
  const noteEdit = () => {
    clearTimeout(hideTimer);
    status.textContent =
      values() === saved ? '' : '保存していない変更があります';
    showBar();
  };

  const render = (o: Overview) => {
    repos.value = o.config.repos.join('\n');
    budget.value = String(o.config.claude.monthly_budget_usd);
    runBudget.value = String(o.config.claude.run_budget_usd);
    autonomy.value = o.config.autonomy;
    showMeaning();
    model.value = o.config.claude.model ?? '';
    agentApp.appId.value = o.config.agentApp?.appId ?? '';
    saved = values();
    home.textContent = `データの置き場所: ${o.home}`;
    overviewText.textContent = [
      o.viewer ? `@${o.viewer}` : 'gh 未ログイン',
      `今月 ${usd(o.spentThisMonthUsd)} / ${usd(o.config.claude.monthly_budget_usd)}`,
    ].join(' ・ ');
  };

  let current: Overview | undefined;
  const save = async () => {
    if (!current) return;
    clearTimeout(hideTimer);
    status.textContent = '保存中…';
    saveButton.disabled = true;
    showBar();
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
      hideTimer = setTimeout(() => {
        status.textContent = '';
        showBar();
      }, SAVED_SHOWN_MS);
      window.dispatchEvent(new CustomEvent('twin:config'));
    } catch (error) {
      status.textContent = `保存できませんでした: ${errorText(error)}`;
    } finally {
      saveButton.disabled = false;
      showBar();
    }
  };
  saveButton.addEventListener('click', () => void save());

  autonomy.addEventListener('change', showMeaning);
  for (const input of [
    repos,
    budget,
    runBudget,
    autonomy,
    model,
    agentApp.appId,
  ]) {
    input.addEventListener('input', noteEdit);
    input.addEventListener('change', noteEdit);
  }

  clear(
    slots.delegation,
    el('h2', {}, '任せ方'),
    el('div', { class: 'deleg' }, autonomy, meaning),
    caveat,
    el(
      'p',
      { class: 'muted ask-head' },
      'どの任せ方でも、必ずあなたに聞くもの',
    ),
    el(
      'ul',
      { class: 'ask-always' },
      ...ALWAYS_ASK.map((a) => el('li', {}, a.label)),
    ),
  );
  clear(
    slots.budget,
    el('h2', {}, '費用とモデル'),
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
      '1 回の上限を超えると、その実行は止まります。1 か月の上限に達すると、新しい実行を始めません',
    ),
    el('label', { class: 'field' }, el('span', {}, 'モデル'), model),
  );
  clear(
    slots.repos,
    el('h2', {}, '扱うリポジトリ'),
    repos,
    el(
      'p',
      { class: 'muted' },
      'owner/repo の形で、1 行に 1 つ書きます。その Issue だけを扱います。作業用のコピーをこの Mac に作って進めるので、元のリポジトリの作業中のファイルには触りません',
    ),
  );
  clear(slots.agentApp, agentApp.node);
  clear(slots.bar, status, saveButton);

  void window.twin
    .overview()
    .then((o) => {
      current = o;
      render(o);
    })
    .catch((error: unknown) => {
      status.textContent = errorText(error);
      showBar();
    });
}
