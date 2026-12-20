import type { Autonomy } from '../shared/types';
import { afterCreateNote } from './autonomy';
import { clear, el, errorText } from './dom';

/** 上の帯の「新しい課題を渡す」。Issue を作ったら、そのまま分身を始める */
export function newTaskForm(deps: {
  /** Issue を作ったあと、一覧を読み直す */
  refresh: () => Promise<void>;
  /** 分身を始める（開始の失敗は reject） */
  start: (id: string) => Promise<unknown>;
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
            formStatus.textContent = '分身を始めています…';
            await deps.refresh();
            const started = await deps.start(t.id).then(
              () => '',
              (e: unknown) =>
                `Issue は作りましたが、分身を始められませんでした: ${errorText(e)}`,
            );
            formStatus.textContent = started;
            openIssue(t.id);
          })
          .catch((e: unknown) => (formStatus.textContent = errorText(e)))
          .finally(() => (createButton.disabled = false));
      },
    },
    'Issue を作って任せる',
  );

  // 開いたら、帯の上に開いたままの欄を残さない
  const openIssue = (id: string) => {
    root.open = false;
    deps.open(id);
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
      el(
        'div',
        { class: 'adopt' },
        adoptInput,
        el(
          'button',
          {
            type: 'button',
            class: 'secondary',
            onclick: () => {
              formStatus.textContent = '分身に任せる準備をしています…';
              void window.twin
                .adoptTicket(adoptInput.value)
                .then((t) => {
                  adoptInput.value = '';
                  formStatus.textContent = '';
                  void deps.refresh().then(() => openIssue(t.id));
                })
                .catch((e: unknown) => (formStatus.textContent = errorText(e)));
            },
          },
          '任せる',
        ),
      ),
    ),
  );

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
