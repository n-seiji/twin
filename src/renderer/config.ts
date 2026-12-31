import type { Overview } from '../shared/types';
import { AUTONOMY_OPTIONS, autonomyMeaning } from './autonomy';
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

type Autonomy = Overview['config']['autonomy'];

/** 任せ方の選択肢と、選んだ段階の意味の文。文は選ぶたびに差し替える */
function autonomySection(): {
  node: HTMLElement[];
  select: HTMLSelectElement;
  showMeaning: () => void;
} {
  const select = el(
    'select',
    { 'aria-label': '任せ方' },
    ...AUTONOMY_OPTIONS.map((o) => el('option', { value: o.value }, o.label)),
  );
  const meaning = el('div', { class: 'deleg-meaning' });
  const caveat = el('p', { class: 'muted' });
  const conditions = el('details');
  const showMeaning = () => {
    const level = select.value as Autonomy;
    const { summary, heading, details } = autonomyMeaning(level);
    if (heading) {
      clear(
        conditions,
        el('summary', {}, heading),
        ...details.map((text) => el('p', {}, text)),
      );
    }
    clear(meaning, summary, heading && conditions);
    caveat.textContent =
      AUTONOMY_OPTIONS.find((o) => o.value === level)?.caveat ?? '';
  };
  select.addEventListener('change', showMeaning);
  return {
    node: [
      el('h2', {}, '任せ方'),
      el('div', { class: 'deleg' }, select, meaning),
      caveat,
    ],
    select,
    showMeaning,
  };
}

function budgetSection(): {
  node: HTMLElement[];
  budget: HTMLInputElement;
  runBudget: HTMLInputElement;
  model: HTMLInputElement;
} {
  const budget = el('input', { type: 'number', min: '0', step: '1' });
  const runBudget = el('input', { type: 'number', min: '0.5', step: '0.5' });
  const model = el('input', {
    type: 'text',
    placeholder: '空欄なら Claude Code の既定',
  });
  const field = (label: string, input: HTMLElement) =>
    el('label', { class: 'field' }, el('span', {}, label), input);
  return {
    node: [
      el('h2', {}, '費用とモデル'),
      el(
        'div',
        { class: 'row' },
        field('1 か月の上限（USD）', budget),
        field('1 回の実行の上限（USD）', runBudget),
      ),
      el(
        'p',
        { class: 'muted' },
        '1 回の上限を超えると、その実行は止まります。1 か月の上限に達すると、新しい実行も「分身に聞く」も始めません。動いている実行は、いまの段階が終わると止まります。0 にもできます',
      ),
      field('モデル', model),
    ],
    budget,
    runBudget,
    model,
  };
}

function reposSection(): { node: HTMLElement[]; repos: HTMLTextAreaElement } {
  const repos = el('textarea', {
    rows: '4',
    placeholder: 'owner/repo',
    'aria-label': '扱うリポジトリ',
  });
  return {
    node: [
      el('h2', {}, '扱うリポジトリ'),
      repos,
      el(
        'p',
        { class: 'muted' },
        'owner/repo の形で、1 行に 1 つ書きます。その Issue だけを扱います。作業用のコピーをこの Mac に作って進めるので、元のリポジトリの作業中のファイルには触りません',
      ),
    ],
    repos,
  };
}

interface Fields {
  repos: HTMLTextAreaElement;
  budget: HTMLInputElement;
  runBudget: HTMLInputElement;
  autonomy: HTMLSelectElement;
  model: HTMLInputElement;
  appId: HTMLInputElement;
}

type Config = Overview['config'];

const valuesOf = (f: Fields): string =>
  JSON.stringify([
    f.repos.value,
    f.budget.value,
    f.runBudget.value,
    f.autonomy.value,
    f.model.value,
    f.appId.value,
  ]);

function show(f: Fields, config: Config): void {
  f.repos.value = config.repos.join('\n');
  f.budget.value = String(config.claude.monthly_budget_usd);
  f.runBudget.value = String(config.claude.run_budget_usd);
  f.autonomy.value = config.autonomy;
  f.model.value = config.claude.model ?? '';
  f.appId.value = config.agentApp?.appId ?? '';
}

/** いまの欄の値を、読んだ設定に重ねた新しい設定にする（読んだ設定は書き換えない） */
function edited(f: Fields, base: Config): Config {
  const config = structuredClone(base);
  config.repos = f.repos.value
    .split(/[\s,]+/)
    .map((r) => r.trim())
    .filter(Boolean);
  config.claude.monthly_budget_usd =
    f.budget.valueAsNumber >= 0
      ? f.budget.valueAsNumber
      : config.claude.monthly_budget_usd;
  config.claude.run_budget_usd =
    Number(f.runBudget.value) || config.claude.run_budget_usd;
  config.autonomy = f.autonomy.value as Autonomy;
  config.claude.model = f.model.value.trim() || undefined;
  const appId = f.appId.value.trim();
  config.agentApp = appId ? { appId } : undefined;
  return config;
}

/**
 * 設定（config.yaml）: 任せ方、予算、モデル、扱うリポジトリ、GitHub App の ID。
 * 欄は 1 度だけ作って使い回す（読み直しで、打ちかけの値を消さない）。保存は 1 つで、変更があるあいだだけ帯が出る
 */
export function mountConfig(
  slots: ConfigSlots,
  overviewText: HTMLElement,
): void {
  const delegation = autonomySection();
  const costs = budgetSection();
  const repoList = reposSection();
  const agentApp = agentAppSection();
  const fields: Fields = {
    repos: repoList.repos,
    budget: costs.budget,
    runBudget: costs.runBudget,
    autonomy: delegation.select,
    model: costs.model,
    appId: agentApp.appId,
  };
  const status = el('span', { class: 'muted' });
  const saveButton = el('button', { type: 'button' }, '保存');

  const values = () => valuesOf(fields);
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

  const showSpent = (o: Overview) => {
    overviewText.textContent = [
      o.viewer ? `@${o.viewer}` : 'gh 未ログイン',
      `今月 ${usd(o.spentThisMonthUsd)} / ${usd(o.config.claude.monthly_budget_usd)}`,
    ].join('\n');
  };
  // 一覧の読み直しが読んだ、いまの費用。欄は打ちかけの値があるので触らない
  window.addEventListener('twin:overview', (event) =>
    showSpent((event as CustomEvent<Overview>).detail),
  );

  const render = (o: Overview) => {
    show(fields, o.config);
    delegation.showMeaning();
    saved = values();
    slots.home.textContent = `データの置き場所: ${o.home}`;
    showSpent(o);
  };

  let current: Overview | undefined;
  const save = async () => {
    if (!current) return;
    clearTimeout(hideTimer);
    status.textContent = '保存中…';
    saveButton.disabled = true;
    showBar();
    try {
      current = await window.twin.saveConfig(edited(fields, current.config));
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
  for (const input of Object.values(fields)) {
    input.addEventListener('input', noteEdit);
    input.addEventListener('change', noteEdit);
  }

  clear(slots.delegation, ...delegation.node);
  clear(slots.budget, ...costs.node);
  clear(slots.repos, ...repoList.node);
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
