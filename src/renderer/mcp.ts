import type { LoginEvent, McpServer } from '../shared/types';
import { clear, el, errorText } from './dom';

/**
 * MCP サーバー（設定の画面）。Claude Code の設定（~/.claude.json）を同梱の `claude mcp` で読み書きする。
 * ここでつないだものは、普段の Claude Code と分身のエージェントの両方で使える。
 */

const STATUS: Record<McpServer['status'], string> = {
  connected: '接続済み',
  needs_auth: 'ログインが必要',
  failed: '接続できない',
  pending: '承認待ち',
  unknown: '不明',
};

export function mountMcp(section: HTMLElement): void {
  const list = el('ul', { class: 'mcp-list' });
  const status = el('p', { class: 'muted' });
  const loginBox = el('div', { class: 'login', hidden: true });

  // 追加のフォーム
  const name = el('input', { type: 'text', placeholder: '名前（例: sentry）' });
  const transport = el(
    'select',
    {},
    el('option', { value: 'http' }, 'HTTP（URL）'),
    el('option', { value: 'sse' }, 'SSE（URL）'),
    el('option', { value: 'stdio' }, 'ローカルのコマンド'),
  );
  const target = el('input', {
    type: 'text',
    placeholder: 'https://mcp.example.com/mcp',
  });
  const extra = el('input', {
    type: 'password',
    placeholder: '任意: ヘッダー（Authorization: Bearer …）',
    autocomplete: 'off',
  });
  const formStatus = el('span', { class: 'muted' });

  transport.addEventListener('change', () => {
    const stdio = transport.value === 'stdio';
    target.placeholder = stdio
      ? 'npx -y @example/mcp-server'
      : 'https://mcp.example.com/mcp';
    extra.placeholder = stdio
      ? '任意: 環境変数（API_KEY=…、空白区切り）'
      : '任意: ヘッダー（Authorization: Bearer …）';
  });

  let loggingIn: string | undefined;
  let loginUrl: string | undefined;

  const render = (servers: McpServer[]) => {
    status.textContent = servers.length
      ? ''
      : 'まだありません。Claude Code でつないだものもここに出ます';
    clear(
      list,
      ...servers.map((s) =>
        el(
          'li',
          { class: `mcp mcp-${s.status}` },
          el(
            'div',
            { class: 'row between' },
            el('strong', {}, s.name),
            el('span', { class: 'badge' }, STATUS[s.status]),
          ),
          el('div', { class: 'muted target' }, s.target),
          s.status !== 'connected' && s.detail
            ? el('div', { class: 'muted' }, s.detail)
            : null,
          el(
            'div',
            { class: 'row' },
            s.transport && s.transport !== 'stdio'
              ? el(
                  'button',
                  {
                    type: 'button',
                    class: 'secondary',
                    disabled: Boolean(loggingIn),
                    onclick: () => startLogin(s.name),
                  },
                  'ブラウザでログイン',
                )
              : null,
            el(
              'button',
              {
                type: 'button',
                class: 'secondary',
                onclick: () => remove(s.name),
              },
              '削除',
            ),
          ),
        ),
      ),
    );
  };

  const refresh = () => {
    status.textContent = '接続を確認しています…（少し時間がかかります）';
    void window.twin
      .listMcp()
      .then(render)
      .catch((e: unknown) => (status.textContent = errorText(e)));
  };

  const remove = (n: string) => {
    if (
      !confirm(
        `${n} を削除しますか？（この Mac の Claude Code からも消えます）`,
      )
    )
      return;
    status.textContent = '削除しています…';
    void window.twin
      .removeMcp(n)
      .then(render)
      .catch((e: unknown) => (status.textContent = errorText(e)));
  };

  const loginFailed = (error: unknown) => {
    loggingIn = undefined;
    loginBox.hidden = true;
    status.textContent = errorText(error);
  };
  window.twin.onCoreStopped((message) => {
    if (loggingIn) loginFailed(message);
  });

  const startLogin = (n: string) => {
    loggingIn = n;
    loginUrl = undefined;
    clear(
      loginBox,
      el(
        'p',
        { class: 'muted' },
        `${n}: ブラウザでログインを続けてください。終わると自動で戻ります。`,
      ),
      el(
        'div',
        { class: 'row' },
        el(
          'button',
          {
            type: 'button',
            class: 'secondary',
            onclick: () => loginUrl && void window.twin.openLoginUrl(loginUrl),
          },
          'ページを開く',
        ),
        el(
          'button',
          {
            type: 'button',
            class: 'secondary',
            onclick: () => void window.twin.cancelLogin().catch(loginFailed),
          },
          '中止',
        ),
      ),
    );
    loginBox.hidden = false;
    void window.twin.loginMcp(n).catch(loginFailed);
  };

  window.twin.onLoginEvent((event: LoginEvent) => {
    if (event.target !== loggingIn) return;
    if (event.type === 'url') loginUrl = event.url;
    if (event.type === 'done' || event.type === 'failed') {
      loggingIn = undefined;
      loginBox.hidden = true;
      status.textContent =
        event.type === 'done' ? 'ログインしました' : event.message;
      refresh();
    }
  });

  const addButton = el('button', { type: 'button' }, '追加');
  addButton.addEventListener('click', async () => {
    if (addButton.disabled) return;
    addButton.disabled = true;
    const fields = [name, transport, target, extra];
    const sent = fields.map((field) => field.value);
    const serverName = name.value.trim();
    formStatus.textContent = '追加しています…';
    const stdio = transport.value === 'stdio';
    const extras = extra.value.trim();
    try {
      const servers = await window.twin.addMcp({
        name: serverName,
        transport: transport.value as 'http' | 'sse' | 'stdio',
        url: stdio ? undefined : target.value.trim(),
        command: stdio ? target.value.trim() : undefined,
        headers: !stdio && extras ? [extras] : undefined,
        env: stdio && extras ? extras.split(/\s+/) : undefined,
      });
      if (fields.every((field, index) => field.value === sent[index])) {
        name.value = '';
        target.value = '';
        extra.value = '';
      }
      formStatus.textContent = `${serverName} を追加しました。ログインが必要なら「ブラウザでログイン」を押してください`;
      render(servers);
    } catch (error) {
      formStatus.textContent = errorText(error);
    } finally {
      addButton.disabled = false;
    }
  });

  clear(
    section,
    el(
      'div',
      { class: 'row between' },
      el('h2', {}, 'つなぐ道具（MCP）'),
      el(
        'button',
        { type: 'button', class: 'secondary', onclick: refresh },
        '接続を確かめる',
      ),
    ),
    el(
      'p',
      { class: 'muted' },
      'Claude Code の設定に追加します。ここでつないだものは、普段の Claude Code と分身の両方で使えます',
    ),
    list,
    status,
    loginBox,
    el(
      'details',
      { class: 'new' },
      el('summary', {}, 'MCP を追加'),
      el('div', { class: 'row' }, name, transport),
      target,
      extra,
      el('div', { class: 'row' }, addButton, formStatus),
    ),
  );
}
