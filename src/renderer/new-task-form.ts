import type { Autonomy } from '../shared/types';
import { afterCreateNote } from './autonomy';
import { clear, el, errorText } from './dom';

/** 上の帯の「新しい課題を渡す」。Issue を作っても、既存の Issue を任せても、そのまま分身を始める */
export function newTaskForm(deps: {
  /** 任せたあと、一覧を読み直す */
  refresh: () => Promise<void>;
  /** 分身を始める。失敗は開いたチケットの「始める」の横に出る（この欄は閉じるので、ここには書かない） */
  start: (id: string) => void;
  open: (id: string) => void;
}) {
  const repoSelect = el('select');
  const title = el('input', {
    type: 'text',
    placeholder: '課題（例: ログインが面倒）',
  });
  const body = el('textarea', {
    rows: '4',
    placeholder: '詳しく（任意）。分かっていることや困っている場面など',
  });
  const adoptInput = el('input', {
    type: 'text',
    placeholder: 'owner/repo#123 か Issue の URL',
    'aria-label': '任せる既存の Issue',
  });
  const adoptButton = el(
    'button',
    {
      type: 'button',
      class: 'secondary',
      onclick: () => {
        adoptButton.disabled = true;
        formStatus.textContent = '分身に任せる準備をしています…';
        void window.twin
          .adoptTicket(adoptInput.value)
          .then((t) => {
            adoptInput.value = '';
            return begin(t.id);
          })
          .catch((e: unknown) => (formStatus.textContent = errorText(e)))
          .finally(() => (adoptButton.disabled = false));
      },
    },
    '任せる',
  );
  const note = el('p', { class: 'muted form-note' });
  const formStatus = el('span', { class: 'muted' });
  const createButton = el(
    'button',
    {
      type: 'button',
      onclick: () => {
        createButton.disabled = true;
        formStatus.textContent = 'Issue を作っています…';
        void window.twin
          .createTicket(repoSelect.value, title.value, body.value)
          .then(async (t) => {
            title.value = '';
            body.value = '';
            await begin(t.id);
          })
          .catch((e: unknown) => (formStatus.textContent = errorText(e)))
          .finally(() => (createButton.disabled = false));
      },
    },
    'Issue を作って任せる',
  );

  const begin = async (id: string) => {
    formStatus.textContent = '分身を始めています…';
    await deps.refresh();
    formStatus.textContent = '';
    // 開いたら、帯の上に開いたままの欄を残さない
    root.open = false;
    deps.open(id);
    deps.start(id);
  };

  const root = el(
    'details',
    { class: 'new' },
    el('summary', {}, '新しい課題を渡す'),
    el(
      'div',
      { class: 'new-panel' },
      el('label', { class: 'field' }, el('span', {}, 'リポジトリ'), repoSelect),
      title,
      body,
      el('div', { class: 'row' }, createButton, formStatus),
      note,
      el('p', { class: 'muted' }, 'または、既存の Issue を任せる'),
      el('div', { class: 'adopt' }, adoptInput, adoptButton),
    ),
  );

  // 作っている・任せている最中は閉じない（失敗の文が、この欄の中に出る）
  const closable = () =>
    root.open && !createButton.disabled && !adoptButton.disabled;
  // click ではなく pointerdown: 欄の字を選ぶドラッグを外で放しても閉じない
  const closeOutside = (e: Event) => {
    if (closable() && !root.contains(e.target as Node)) root.open = false;
  };
  document.addEventListener('pointerdown', closeOutside);
  document.addEventListener('focusin', closeOutside);
  document.addEventListener('keydown', (e) => {
    // 変換中の Escape は、変換の取り消し
    if (e.key !== 'Escape' || e.isComposing || !closable()) return;
    const hadFocus = root.contains(document.activeElement);
    root.open = false;
    if (hadFocus) root.querySelector('summary')?.focus();
  });

  return {
    root,
    /** 読み直しのたびに呼ばれる。選んでいるリポジトリは、まだ一覧にあれば保つ */
    setRepos: (repos: string[]) => {
      const chosen = repoSelect.value;
      clear(repoSelect, ...repos.map((r) => el('option', { value: r }, r)));
      if (repos.includes(chosen)) repoSelect.value = chosen;
    },
    setAutonomy: (a: Autonomy) => (note.textContent = afterCreateNote(a)),
  };
}
