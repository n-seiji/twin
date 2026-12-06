import './style.css';
import type { AuthMode, AuthSettingsView, CheckId, CheckResult } from '../shared/types';

// 試作の画面: 左に「認証の設定」と「確かめること 4 点」、右（main が配置する）にプレビュー欄。
// MVP ではここにチケット一覧と経過が入る。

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
  <header>
    <h1>twin</h1>
    <span class="tag">試作</span>
  </header>

  <section>
    <h2>Claude の認証</h2>
    <form id="auth">
      <label class="choice">
        <input type="radio" name="mode" value="subscription" />
        <span>
          <strong>Claude のサブスクリプション</strong>
          <small>この Mac の Claude Code のログインを使います。別のトークンを使う場合は、下に <code>claude setup-token</code> の出力を貼ってください</small>
        </span>
      </label>
      <input type="password" id="oauthToken" placeholder="OAuth トークン（任意）" autocomplete="off" />

      <label class="choice">
        <input type="radio" name="mode" value="apiKey" />
        <span>
          <strong>API キー</strong>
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
      <h2>確かめること</h2>
      <button id="run" type="button">確認を実行</button>
    </div>
    <ul id="checks"></ul>
  </section>
`;

const form = document.getElementById('auth') as HTMLFormElement;
const oauthInput = document.getElementById('oauthToken') as HTMLInputElement;
const apiKeyInput = document.getElementById('apiKey') as HTMLInputElement;
const authStatus = document.getElementById('authStatus') as HTMLSpanElement;
const runButton = document.getElementById('run') as HTMLButtonElement;
const list = document.getElementById('checks') as HTMLUListElement;

function renderAuth(view: AuthSettingsView): void {
  for (const radio of form.querySelectorAll<HTMLInputElement>('input[name=mode]')) {
    radio.checked = radio.value === view.mode;
  }
  oauthInput.placeholder = view.hasOauthToken ? 'OAuth トークン（保存済み。変更するときだけ入力）' : 'OAuth トークン（任意）';
  apiKeyInput.placeholder = view.hasApiKey ? 'API キー（保存済み。変更するときだけ入力）' : 'sk-ant-…';
  authStatus.textContent = view.encryptionAvailable ? 'キーチェーンで暗号化して保存します' : 'この環境では暗号化が使えないため、トークンやキーは保存できません';
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const mode = (new FormData(form).get('mode') as AuthMode | null) ?? 'subscription';
  void window.twin
    .updateAuthSettings({
      mode,
      oauthToken: oauthInput.value || undefined,
      apiKey: apiKeyInput.value || undefined,
    })
    .then((view) => {
      oauthInput.value = '';
      apiKeyInput.value = '';
      renderAuth(view);
      authStatus.textContent = '保存しました';
    })
    .catch((error: unknown) => {
      authStatus.textContent = `保存できませんでした: ${String(error)}`;
    });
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

for (const check of CHECKS) renderCheck({ ...check, status: 'pending', summary: '「確認を実行」を押してください' });

window.twin.onCheckUpdate(renderCheck);

runButton.addEventListener('click', () => {
  runButton.disabled = true;
  void window.twin.runChecks().finally(() => {
    runButton.disabled = false;
  });
});

void window.twin.getAuthSettings().then(renderAuth);
