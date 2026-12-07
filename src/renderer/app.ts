import './style.css';
import { mountConfig } from './config';
import { mountMcp } from './mcp';
import { mountTickets } from './tickets';
import { readinessProblem } from './readiness';
import type {
  AuthMode,
  AuthSettingsView,
  CheckId,
  CheckResult,
  ClaudeLoginStatus,
  LoginEvent,
} from '../shared/types';

// 画面の枠: 左に名前とチケットの一覧と「設定」、右に選んだチケット（または設定の画面）。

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

const app = document.getElementById('app') as HTMLDivElement;
app.innerHTML = `
  <div class="layout">
  <aside class="side">
    <h1 class="brand"><button type="button" id="brandButton" class="brand-button" aria-label="twin（ホームへ）">twin</button></h1>
    <button type="button" id="homeButton" class="nav-home">ホーム</button>
    <button type="button" id="boardButton" class="nav-home">ボード</button>
    <div class="sidebar" id="sidebar"></div>
    <div class="side-foot">
      <span id="overview" class="muted"></span>
      <button type="button" id="settingsButton" class="secondary">設定</button>
    </div>
  </aside>
  <main class="main" id="main">
  <div class="readiness" id="readiness" role="status" hidden>
    <span id="readinessText"></span>
    <button type="button" id="readinessButton" class="secondary small">設定を開く</button>
  </div>
  <div class="detail" id="detail"></div>

  <div class="settings" id="settings" hidden>
  <div class="row settings-head">
    <button type="button" id="settingsBack" class="link back"><svg class="icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>戻る</button>
    <h2>設定</h2>
  </div>
  <section id="config"></section>
  <section id="mcp"></section>
  <section>
    <h2>Claude の認証</h2>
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
            <input type="text" id="loginCode" placeholder="表示されたコード" autocomplete="off" />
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
      <input type="password" id="apiKey" placeholder="sk-ant-…" autocomplete="off" />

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
    <ul id="checks"></ul>
  </section>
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
const settingsButton = document.getElementById(
  'settingsButton',
) as HTMLButtonElement;
const homeButton = document.getElementById('homeButton') as HTMLButtonElement;
const boardButton = document.getElementById('boardButton') as HTMLButtonElement;
// 「ホーム」「ボード」を選んだ印は、設定を開いておらず、チケットも選んでいないとき、出ている方だけ
let ticketOpen = false;
let idleView: 'home' | 'board' = 'home';
function markNav(): void {
  const idle = settings.hidden && !ticketOpen;
  for (const [button, id] of [
    [homeButton, 'home'],
    [boardButton, 'board'],
  ] as const) {
    const on = idle && idleView === id;
    button.classList.toggle('active', on);
    if (on) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
}
function showSettings(on: boolean): void {
  settings.hidden = !on;
  detail.hidden = on;
  readiness.hidden = on || !readinessText.textContent;
  settingsButton.classList.toggle('active', on);
  (document.getElementById('main') as HTMLElement).scrollTop = 0;
  markNav();
}
settingsButton.addEventListener('click', () =>
  showSettings(Boolean(settings.hidden)),
);
(document.getElementById('settingsBack') as HTMLButtonElement).addEventListener(
  'click',
  () => showSettings(false),
);
window.addEventListener('twin:ticket-selected', (event) => {
  const detail = (
    event as CustomEvent<{ id?: string; view?: 'home' | 'board' }>
  ).detail;
  ticketOpen = Boolean(detail?.id);
  idleView = detail?.view ?? 'home';
  showSettings(false);
});
// 「ホーム」と「twin」の名前は、どの画面からでもホームへ、「ボード」はボードへ
for (const [id, event] of [
  ['homeButton', 'twin:go-home'],
  ['brandButton', 'twin:go-home'],
  ['boardButton', 'twin:go-board'],
] as const)
  (document.getElementById(id) as HTMLButtonElement).addEventListener(
    'click',
    () => window.dispatchEvent(new CustomEvent(event)),
  );
markNav();
(
  document.getElementById('readinessButton') as HTMLButtonElement
).addEventListener('click', () => showSettings(true));

mountTickets(document.getElementById('sidebar') as HTMLElement, detail);
mountConfig(
  document.getElementById('config') as HTMLElement,
  document.getElementById('overview') as HTMLSpanElement,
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

function renderAuth(view: AuthSettingsView): void {
  for (const radio of form.querySelectorAll<HTMLInputElement>(
    'input[name=mode]',
  )) {
    radio.checked = radio.value === view.mode;
  }
  for (const badge of form.querySelectorAll<HTMLElement>('[data-badge]')) {
    const inUse = badge.dataset.badge === view.mode;
    badge.textContent = inUse ? '使用中' : '未使用';
    badge.classList.toggle('in-use', inUse);
  }
  apiKeyInput.placeholder = view.hasApiKey
    ? 'API キー（保存済み。変更するときだけ入力）'
    : 'sk-ant-…';
  authStatus.textContent = view.encryptionAvailable
    ? 'キーチェーンで暗号化して保存します'
    : 'この環境では暗号化が使えないため、API キーは保存できません';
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
      authStatus.textContent = '保存しました';
    })
    .catch((error: unknown) => {
      authStatus.textContent = `保存できませんでした: ${String(error)}`;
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
      void window.twin.getLoginStatus().then((status) => {
        renderLogin(status);
        loginStatusText.textContent = `${event.message} ／ ${describeLogin(status)}`;
      });
      break;
  }
});

loginButton.addEventListener('click', () => {
  setLoginPending(true);
  void window.twin.startLogin();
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
  void window.twin.submitLoginCode(code);
});

loginCancelButton.addEventListener('click', () => {
  void window.twin.cancelLogin();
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

window.twin.onCheckUpdate(renderCheck);

runButton.addEventListener('click', () => {
  runButton.disabled = true;
  void window.twin.runChecks().finally(() => {
    runButton.disabled = false;
  });
});

void window.twin.getAuthSettings().then(renderAuth);
void window.twin.getLoginStatus().then(renderLogin);

// ---- 初回の準備 ----
// 起動したら、お金のかからない確認（tools と entire）だけを自動で行い、足りないものがあれば一言で知らせる。
// agent の確認は費用がかかり、browser の確認はプレビューを表に出すので、ここでは行わない
let startupChecks: CheckResult[] = [];
function refreshReadiness(): void {
  void window.twin
    .overview()
    .then((o) => {
      readinessText.textContent = readinessProblem(startupChecks, o) ?? '';
      readiness.hidden = !readinessText.textContent || !settings.hidden;
    })
    .catch(() => {});
}
void window.twin
  .runChecks(['tools', 'entire'])
  .then((results) => (startupChecks = results))
  .catch(() => {})
  .finally(refreshReadiness);
window.addEventListener('twin:config', refreshReadiness);
