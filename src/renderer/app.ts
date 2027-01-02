import './style.css';
import { errorText } from './dom';
import { mountConfig } from './config';
import { mountMcp } from './mcp';
import { mountKindEditor } from './kind-editor';
import { mountProcedure } from './procedure-view';
import { mountTickets } from './tickets';
import {
  activeAuthMode,
  readinessProblem,
  type OverviewResult,
} from './readiness';
import type {
  AuthMode,
  AuthSettingsView,
  CheckId,
  CheckResult,
  ClaudeLoginStatus,
  LoginEvent,
} from '../shared/types';

// 画面の枠: 左のサイドバーに、ホーム・チケット・手順と任せ方の 3 つの行き先と道具、右に選んだ画面。

const CHECKS: { id: CheckId; title: string }[] = [
  { id: 'tools', title: 'mise で入れたツールを見つけられるか' },
  { id: 'browser', title: '画面内のブラウザを Playwright で操作できるか' },
  { id: 'agent', title: 'Agent SDK が動くか' },
  { id: 'entire', title: 'Entire で分身の作業を記録できるか' },
];

const STATUS_LABEL: Record<CheckResult['status'], string> = {
  pending: '未実行',
  running: '確認中',
  ok: 'OK',
  warn: '注意',
  fail: '失敗',
  skipped: '省略',
};

// サイドバーの印。線 1.4px の 16px。色は文字に従う
const icon = (path: string) =>
  `<svg class="nav-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">${path}</svg>`;
const NAV_ICON = {
  home: icon(
    '<path d="M2.5 7 8 2.5 13.5 7v6a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5Z" stroke-linejoin="round"/><path d="M6.5 13.5v-4h3v4"/>',
  ),
  tickets: icon(
    '<path d="M2 5h12M2 11h12"/><circle cx="5" cy="5" r="1.6" fill="currentColor" stroke="none"/><circle cx="10" cy="11" r="1.6" fill="currentColor" stroke="none"/>',
  ),
  trust: icon(
    '<path d="M3 4h10M3 8h10M3 12h10"/><circle cx="6" cy="4" r="1.4" fill="var(--side)"/><circle cx="10.5" cy="8" r="1.4" fill="var(--side)"/><circle cx="5" cy="12" r="1.4" fill="var(--side)"/>',
  ),
};

const app = document.getElementById('app') as HTMLDivElement;
app.innerHTML = `
  <div class="layout">
  <aside class="side">
    <span class="brand">twin</span>
    <nav class="nav" aria-label="画面">
      <button type="button" id="homeButton" class="nav-item">${NAV_ICON.home}ホーム<b id="waitingCount" class="waiting-count" aria-hidden="true" hidden></b></button>
      <button type="button" id="ticketsButton" class="nav-item">${NAV_ICON.tickets}チケット</button>
      <button type="button" id="trustButton" class="nav-item">${NAV_ICON.trust}手順と任せ方</button>
    </nav>
    <div class="side-tools" id="tools"></div>
    <span id="overview" class="budget"></span>
  </aside>
  <main class="main" id="main">
  <div class="readiness" id="readiness" role="status" hidden>
    <span id="readinessText"></span>
    <button type="button" id="readinessButton" class="secondary small">設定を開く</button>
  </div>
  <div class="detail" id="detail"></div>

  <div class="settings" id="settings" hidden>
  <section id="kinds"></section>
  <section id="procedure"></section>
  <section id="delegation"></section>
  <section id="stopped"></section>
  <section id="budget"></section>
  <section id="repos"></section>
  <section id="agentApp"></section>
  <section id="mcp"></section>
  <section>
    <h2>ログイン</h2>
    <form id="auth">
      <label class="choice">
        <input type="radio" name="mode" value="subscription" />
        <span>
          <strong>Claude のサブスクリプション <span class="badge mode-badge" data-badge="subscription"></span></strong>
          <small>ブラウザで Claude にログインします。ログインはこの Mac の Claude Code と共有されます</small>
        </span>
      </label>
      <div id="login" class="login">
        <p id="loginStatus" class="muted">ログイン状態を確認中…</p>
        <div class="row">
          <button type="button" id="loginButton">Claude でログイン</button>
          <button type="button" id="logoutButton" class="secondary" hidden>ログアウト</button>
        </div>
        <div id="loginPending" hidden>
          <p class="muted">ブラウザでログインを続けてください。終わると自動でここに戻ります。</p>
          <p class="muted">ブラウザが開かないときは <a href="#" id="loginLink">ログインのページを開く</a>。ログイン後にコードが表示されたら、下に貼ってください。</p>
          <div class="row">
            <input type="text" id="loginCode" aria-label="表示されたコード" placeholder="表示されたコード" autocomplete="off" />
            <button type="button" id="loginCodeButton">送信</button>
            <button type="button" id="loginCancelButton" class="secondary">中止</button>
          </div>
        </div>
      </div>

      <label class="choice">
        <input type="radio" name="mode" value="apiKey" />
        <span>
          <strong>API キー <span class="badge mode-badge" data-badge="apiKey"></span></strong>
          <small>Claude Console で発行した API キーを使います（従量課金）</small>
        </span>
      </label>
      <input type="password" id="apiKey" aria-label="API キー" placeholder="sk-ant-…" autocomplete="off" />

      <div class="row">
        <button type="submit">保存</button>
        <span id="authStatus" class="muted"></span>
      </div>
    </form>
  </section>
  <section>
    <div class="row between">
      <h2>確認</h2>
      <button id="run" type="button">確認を実行</button>
    </div>
    <p id="checkError" role="status" hidden></p>
    <ul id="checks"></ul>
  </section>
  <p id="dataHome" class="muted"></p>
  <div class="save-bar" id="saveBar" hidden></div>
  </div>
  </main>
  </div>
`;

// ---- 設定の画面（メインの領域を差し替える） ----
const detail = document.getElementById('detail') as HTMLDivElement;
const readiness = document.getElementById('readiness') as HTMLDivElement;
const readinessText = document.getElementById(
  'readinessText',
) as HTMLSpanElement;
const settings = document.getElementById('settings') as HTMLDivElement;
const homeButton = document.getElementById('homeButton') as HTMLButtonElement;
const ticketsButton = document.getElementById(
  'ticketsButton',
) as HTMLButtonElement;
const trustButton = document.getElementById('trustButton') as HTMLButtonElement;
// 3 つの行き先のうち、いま出している 1 つに選んだ印を付ける。設定の画面（手順と任せ方）を開いているときは、それだけ
let view: 'home' | 'tickets' = 'home';
function markNav(): void {
  const open = settings.hidden ? view : 'trust';
  for (const [button, id] of [
    [homeButton, 'home'],
    [ticketsButton, 'tickets'],
    [trustButton, 'trust'],
  ] as const) {
    const on = open === id;
    button.classList.toggle('active', on);
    if (on) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
}
function showSettings(on: boolean): void {
  settings.hidden = !on;
  detail.hidden = on;
  readiness.hidden = on || !readinessText.textContent;
  (document.getElementById('main') as HTMLElement).scrollTop = 0;
  markNav();
  window.dispatchEvent(new CustomEvent('twin:settings', { detail: { on } }));
}
trustButton.addEventListener('click', () => showSettings(true));
// ホームの「上限は「手順と任せ方」で変えられます」から、上限の欄へ
window.addEventListener('twin:open-budget', () => {
  showSettings(true);
  const input = document.querySelector<HTMLInputElement>('#budget input');
  if (!input) return;
  input.focus({ preventScroll: true });
  // そのまま打った数字で置き換える（選ばないと、いまの上限の後ろに付く）
  input.select();
  // 上の「種類」と「手順」は開いたあとに読み込まれて伸びる。本人が触るまでは、欄を見える位置に保つ
  const keep = new ResizeObserver(() =>
    input.scrollIntoView({ block: 'center' }),
  );
  keep.observe(settings);
  for (const type of ['wheel', 'pointerdown', 'keydown', 'focusout'])
    document.addEventListener(type, () => keep.disconnect(), {
      once: true,
      capture: true,
    });
});
window.addEventListener('twin:view', (event) => {
  view = (event as CustomEvent<{ view: 'home' | 'tickets' }>).detail.view;
  showSettings(false);
});
// 返事を待っている相談の数。「ホーム」の横に、朱の札で数を出す（無いときは出さない）
const waitingCount = document.getElementById('waitingCount') as HTMLElement;
window.addEventListener('twin:waiting', (event) => {
  const count = (event as CustomEvent<{ count: number }>).detail.count;
  waitingCount.hidden = count === 0;
  waitingCount.textContent = String(count);
  homeButton.setAttribute(
    'aria-label',
    count === 0 ? 'ホーム' : `ホーム、あなたの番 ${count} 件`,
  );
});
homeButton.addEventListener('click', () =>
  window.dispatchEvent(new CustomEvent('twin:go-home')),
);
// チケットにいるときに押すと、選んだチケットを外す。設定の画面からは、選びを残したままチケットへ戻る
ticketsButton.addEventListener('click', () =>
  window.dispatchEvent(
    new CustomEvent('twin:go-tickets', { detail: { reset: settings.hidden } }),
  ),
);
markNav();
(
  document.getElementById('readinessButton') as HTMLButtonElement
).addEventListener('click', () => showSettings(true));

mountTickets(document.getElementById('tools') as HTMLElement, detail);
const slot = (id: string) => document.getElementById(id) as HTMLElement;
mountKindEditor(slot('kinds'));
mountProcedure(slot('procedure'), slot('stopped'));
let overview: OverviewResult | undefined;
mountConfig(
  {
    delegation: slot('delegation'),
    budget: slot('budget'),
    repos: slot('repos'),
    agentApp: slot('agentApp'),
    home: slot('dataHome'),
    bar: slot('saveBar'),
  },
  document.getElementById('overview') as HTMLSpanElement,
  (result) => {
    overview = result;
    refreshReadiness();
  },
);
mountMcp(document.getElementById('mcp') as HTMLElement);

const form = document.getElementById('auth') as HTMLFormElement;
const loginStatusText = document.getElementById(
  'loginStatus',
) as HTMLSpanElement;
const loginButton = document.getElementById('loginButton') as HTMLButtonElement;
const logoutButton = document.getElementById(
  'logoutButton',
) as HTMLButtonElement;
const loginPending = document.getElementById('loginPending') as HTMLDivElement;
const loginLink = document.getElementById('loginLink') as HTMLAnchorElement;
const loginCodeInput = document.getElementById('loginCode') as HTMLInputElement;
const loginCodeButton = document.getElementById(
  'loginCodeButton',
) as HTMLButtonElement;
const loginCancelButton = document.getElementById(
  'loginCancelButton',
) as HTMLButtonElement;
const apiKeyInput = document.getElementById('apiKey') as HTMLInputElement;
const authStatus = document.getElementById('authStatus') as HTMLSpanElement;
const runButton = document.getElementById('run') as HTMLButtonElement;
const list = document.getElementById('checks') as HTMLUListElement;

let savedMode: AuthMode | undefined;
let loggedIn: boolean | undefined;
function renderAuthBadges(): void {
  // ログイン状態を読むまでは出さない（ログイン済みでも、一瞬「未使用」と出てしまう）
  if (!savedMode || loggedIn === undefined) return;
  const active = activeAuthMode(savedMode, loggedIn);
  for (const badge of form.querySelectorAll<HTMLElement>('[data-badge]')) {
    const inUse = badge.dataset.badge === active;
    badge.textContent = inUse ? '使用中' : '未使用';
    badge.classList.toggle('in-use', inUse);
  }
}

function renderAuth(view: AuthSettingsView): void {
  for (const radio of form.querySelectorAll<HTMLInputElement>(
    'input[name=mode]',
  )) {
    radio.checked = radio.value === view.mode;
  }
  savedMode = view.mode;
  renderAuthBadges();
  apiKeyInput.placeholder = view.hasApiKey
    ? 'API キー（保存済み。変更するときだけ入力）'
    : 'sk-ant-…';
  authStatus.textContent =
    view.warning ??
    (view.encryptionAvailable
      ? 'キーチェーンで暗号化して保存します'
      : 'この環境では暗号化が使えないため、API キーは保存できません');
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const mode =
    (new FormData(form).get('mode') as AuthMode | null) ?? 'subscription';
  void window.twin
    .updateAuthSettings({
      mode,
      apiKey: apiKeyInput.value || undefined,
    })
    .then((view) => {
      apiKeyInput.value = '';
      renderAuth(view);
      authStatus.textContent = '保存しました。' + (view.warning ?? '');
    })
    .catch((error: unknown) => {
      authStatus.textContent = errorText(error);
    });
});

// ---- Claude のサブスクリプションへのログイン ----

let loginUrl: string | undefined;

function describeLogin(status: ClaudeLoginStatus): string {
  if (!status.loggedIn)
    return status.error ? `未ログイン（${status.error}）` : '未ログイン';
  const who = status.email ?? status.organization ?? 'ログイン済み';
  const plan = status.subscription ? `（${status.subscription}）` : '';
  const until = status.expiresAt
    ? ` ・ ${new Date(status.expiresAt).toLocaleDateString()} まで`
    : '';
  return `${who}${plan}${until}`;
}

function renderLogin(status: ClaudeLoginStatus): void {
  loggedIn = status.loggedIn;
  renderAuthBadges();
  loginStatusText.textContent = describeLogin(status);
  loginStatusText.className = status.loggedIn ? 'ok-text' : 'muted';
  loginButton.textContent = status.loggedIn
    ? '別のアカウントでログイン'
    : 'Claude でログイン';
  logoutButton.hidden = !status.loggedIn;
}

function setLoginPending(pending: boolean): void {
  loginPending.hidden = !pending;
  loginButton.disabled = pending;
  logoutButton.disabled = pending;
  if (!pending) {
    loginUrl = undefined;
    loginCodeInput.value = '';
  }
}

const loginFailed = (error: unknown) => {
  setLoginPending(false);
  loginStatusText.className = 'muted';
  loginStatusText.textContent = errorText(error);
};
window.twin.onCoreStopped(loginFailed);

window.twin.onLoginEvent((event: LoginEvent) => {
  if (event.target !== 'claude') return;
  switch (event.type) {
    case 'url':
      loginUrl = event.url;
      break;
    case 'done':
      setLoginPending(false);
      if (event.status) renderLogin(event.status);
      break;
    case 'failed':
      setLoginPending(false);
      void window.twin
        .getLoginStatus()
        .then((status) => {
          renderLogin(status);
          loginStatusText.textContent = `${event.message} ／ ${describeLogin(status)}`;
        })
        .catch(loginFailed);
      break;
  }
});

loginButton.addEventListener('click', () => {
  setLoginPending(true);
  void window.twin.startLogin().catch(loginFailed);
});

loginLink.addEventListener('click', (event) => {
  event.preventDefault();
  if (loginUrl) void window.twin.openLoginUrl(loginUrl);
  else
    loginStatusText.textContent =
      'ログインのページを準備中です。少し待ってからもう一度押してください';
});

loginCodeButton.addEventListener('click', () => {
  const code = loginCodeInput.value.trim();
  if (!code) return;
  loginCodeInput.value = '';
  void window.twin.submitLoginCode(code).catch(loginFailed);
});

loginCancelButton.addEventListener('click', () => {
  void window.twin.cancelLogin().catch(loginFailed);
});

logoutButton.addEventListener('click', () => {
  if (
    !confirm(
      'ログアウトすると、この Mac の Claude Code からもログアウトします。続けますか？',
    )
  )
    return;
  logoutButton.disabled = true;
  void window.twin
    .logout()
    .then(renderLogin)
    .catch(loginFailed)
    .finally(() => (logoutButton.disabled = false));
});

function renderCheck(result: CheckResult): void {
  let item = list.querySelector<HTMLLIElement>(`li[data-id="${result.id}"]`);
  if (!item) {
    item = document.createElement('li');
    item.dataset.id = result.id;
    list.append(item);
  }
  item.className = `check ${result.status}`;
  item.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'row between';
  const title = document.createElement('strong');
  title.textContent = result.title;
  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.textContent = STATUS_LABEL[result.status];
  head.append(title, badge);
  const summary = document.createElement('p');
  summary.textContent = result.summary;
  item.append(head, summary);
  if (result.details) {
    const details = document.createElement('details');
    const s = document.createElement('summary');
    s.textContent = '詳細';
    const pre = document.createElement('pre');
    pre.textContent = JSON.stringify(result.details, null, 2);
    details.append(s, pre);
    item.append(details);
  }
}

for (const check of CHECKS)
  renderCheck({
    ...check,
    status: 'pending',
    summary: '「確認を実行」を押してください',
  });

let checks: CheckResult[] = [];
function refreshReadiness(): void {
  if (overview === undefined) return;
  readinessText.textContent = readinessProblem(checks, overview) ?? '';
  readiness.hidden = !readinessText.textContent || !settings.hidden;
}
window.twin.onCheckUpdate((result) => {
  renderCheck(result);
  if (result.id !== 'tools' || !['ok', 'warn', 'fail'].includes(result.status))
    return;
  checks = [result];
  refreshReadiness();
});

const checkError = slot('checkError');
const checksFailed = (error: unknown) => {
  const summary = errorText(error);
  for (const check of CHECKS) {
    if (list.querySelector(`li.running[data-id="${check.id}"]`))
      renderCheck({
        ...check,
        status: 'fail',
        summary: '確認が中断されました',
      });
  }
  checkError.textContent = summary;
  checkError.hidden = false;
};

runButton.addEventListener('click', () => {
  checkError.hidden = true;
  runButton.disabled = true;
  void window.twin
    .runChecks()
    .catch(checksFailed)
    .finally(() => {
      runButton.disabled = false;
    });
});

void window.twin
  .getAuthSettings()
  .then(renderAuth)
  .catch((error: unknown) => {
    authStatus.textContent = errorText(error);
  });
void window.twin.getLoginStatus().then(renderLogin).catch(loginFailed);

// ---- 初回の準備 ----
// 起動したら、お金のかからない確認（tools と entire）だけを自動で行い、足りないものがあれば一言で知らせる。
// agent の確認は費用がかかり、browser の確認はプレビューを表に出すので、ここでは行わない
void window.twin.runChecks(['tools', 'entire']).catch(checksFailed);
