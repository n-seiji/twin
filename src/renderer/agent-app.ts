import { clear, el, errorText } from './dom';

/** 設定の「分身用の GitHub App」。App ID は config.yaml（保存ボタンで一緒に保存）、秘密鍵は main が暗号化して保存する（画面には戻らない） */
export function agentAppSection(): {
  node: HTMLElement;
  appId: HTMLInputElement;
} {
  const appId = el('input', { type: 'text', placeholder: '例: 1234567' });
  const state = el('span', { class: 'muted' });
  const load = el('button', { type: 'button' }, '秘密鍵（.pem）を読み込む');
  const remove = el('button', { type: 'button' }, '外す');

  const render = (hasKey: boolean) => {
    state.textContent = hasKey ? '設定済み' : '未設定';
    remove.hidden = !hasKey;
  };
  const run = async (
    action: () => Promise<
      { hasAgentAppKey: boolean; warning?: string } | undefined
    >,
  ) => {
    try {
      const view = await action();
      if (view) {
        render(view.hasAgentAppKey);
        if (view.warning) state.textContent += '。' + view.warning;
      }
    } catch (error) {
      state.textContent = errorText(error);
    }
  };
  load.addEventListener(
    'click',
    () => void run(() => window.twin.loadAgentAppKey()),
  );
  remove.addEventListener(
    'click',
    () => void run(() => window.twin.clearAgentAppKey()),
  );
  render(false);
  void run(() => window.twin.getAuthSettings());

  const node = el('div', {});
  clear(
    node,
    el('h2', {}, '分身用の GitHub App'),
    el(
      'p',
      { class: 'muted' },
      '設定すると、分身はあなたの権限ではなく、この App の権限（コードの push と PR の作成だけ）で GitHub を操作します。',
    ),
    el('label', { class: 'field' }, el('span', {}, 'App ID'), appId),
    el('div', { class: 'row' }, load, remove, state),
  );
  return { node, appId };
}
