import { CORE_STOPPED, type Autonomy } from '../shared/types';
import { afterCreateNote } from './autonomy';
import { clear, el, errorText } from './dom';

/** 上の帯の「新しい課題を渡す」。Issue を作っても、既存の Issue を任せても、そのまま分身を始める */
export function newTaskForm(deps: {
  place: () => string;
  replying: () => boolean;
  /** 任せたあと、一覧を読み直す */
  refresh: () => Promise<void>;
  /** 分身を始める。失敗は開いたチケットの「始める」の横に出る（この欄は閉じるので、ここには書かない） */
  start: (id: string) => void;
  open: (id: string) => void;
}) {
  let pendingRepos: string[] | undefined;
  /** 書きかけの宛先だったのに、対象から外れたリポジトリ。選び直すまで作らない（別の公開範囲に本文を出さないため） */
  let lost: string | undefined;
  const lostNote = el('p', {
    id: 'new-task-lost',
    class: 'muted form-note',
    role: 'status',
  });
  const setLost = (repo: string | undefined) => {
    lost = repo;
    const text = repo
      ? `${repo} は対象のリポジトリから外れました。渡すリポジトリを選び直してください`
      : '';
    if (lostNote.textContent !== text) lostNote.textContent = text;
    lostNote.hidden = !text;
  };
  setLost(undefined);
  const repoSelect = el('select', {
    'aria-describedby': 'new-task-lost',
    onchange: () => {
      if (repoSelect.value) setLost(undefined);
    },
  });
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
    { type: 'button', class: 'secondary', onclick: () => void submit('adopt') },
    '任せる',
  );
  const note = el('p', { class: 'muted form-note' });
  const formStatus = el('span', { class: 'muted', role: 'status' });
  let stopped = false;
  const awaitingList = new Set<string>();
  const createButton = el(
    'button',
    { type: 'button', onclick: () => void submit('create') },
    'Issue を作って任せる',
  );

  const submit = async (kind: 'create' | 'adopt') => {
    const create = kind === 'create';
    if (create && lost) {
      repoSelect.focus();
      return;
    }
    const button = create ? createButton : adoptButton;
    if (stopped) return;
    const place = deps.place();
    const canReturn = () =>
      place === deps.place() &&
      !deps.replying() &&
      (document.activeElement === document.body ||
        document.activeElement === button);
    const inputs = create ? [repoSelect, title, body] : [adoptInput];
    const controls = [...inputs, createButton, adoptButton];
    for (const field of controls) field.disabled = true;
    formStatus.textContent = create
      ? 'Issue を作っています…'
      : '分身に任せる準備をしています…';
    let id: string | undefined;
    try {
      const ticket = create
        ? await window.twin.createTicket(
            repoSelect.value,
            title.value,
            body.value,
          )
        : await window.twin.adoptTicket(adoptInput.value);
      id = ticket.id;
    } catch (error) {
      const message = errorText(error);
      stopped = message.endsWith(CORE_STOPPED);
      formStatus.textContent = message;
    } finally {
      for (const field of controls) field.disabled = false;
    }
    if (id && create) {
      title.value = '';
      body.value = '';
    }
    if (pendingRepos) form.setRepos(pendingRepos);
    if (!id) {
      if (canReturn()) button.focus();
      return;
    }
    if (!create) adoptInput.value = '';
    const open = () => {
      root.open = false;
      formStatus.textContent = '';
      deps.open(id);
    };
    const follow = canReturn();
    // 作成前の一覧応答で選択が外れないよう、先に読み直しを始める。
    awaitingList.add(id);
    void deps.refresh();
    if (follow) open();
    else {
      formStatus.textContent =
        id + (create ? ' を作りました。 ' : ' を任せました。 ');
      formStatus.append(
        el('button', { type: 'button', class: 'link', onclick: open }, '開く'),
      );
    }
    deps.start(id);
  };

  const root = el(
    'details',
    {
      class: 'new',
      ontoggle: () => {
        if (root.open) title.focus();
      },
    },
    el(
      'summary',
      {
        onclick: (e) => {
          if (createButton.disabled) e.preventDefault();
        },
      },
      '新しい課題を渡す',
    ),
    el(
      'div',
      { class: 'new-panel' },
      el('label', { class: 'field' }, el('span', {}, 'リポジトリ'), repoSelect),
      lostNote,
      title,
      body,
      el('div', { class: 'row' }, createButton, formStatus),
      note,
      el('p', { class: 'muted' }, 'または、既存の Issue を任せる'),
      el('div', { class: 'adopt' }, adoptInput, adoptButton),
    ),
  );

  // 作っている・任せている最中は閉じない（失敗の文が、この欄の中に出る）
  const closable = () => root.open && !createButton.disabled;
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

  const form = {
    root,
    /** 作成直後は GitHub の一覧にまだ載らないことがある。一度載った後は通常どおり扱う。 */
    keepSelection: (
      selected: string | undefined,
      tickets: readonly { id: string }[],
    ) => {
      for (const t of tickets) awaitingList.delete(t.id);
      return (
        selected &&
        (awaitingList.has(selected) || tickets.some((t) => t.id === selected))
      );
    },
    /** 読み直しのたびに呼ばれる。選んでいるリポジトリは、まだ一覧にあれば保つ。書きかけの宛先が外れたら、選び直してもらう */
    setRepos: (repos: string[]) => {
      if (repoSelect.disabled) {
        pendingRepos = repos;
        return;
      }
      pendingRepos = undefined;
      const chosen = lost ?? repoSelect.value;
      const drafting = Boolean(title.value.trim() || body.value.trim());
      const missing = Boolean(chosen) && !repos.includes(chosen);
      setLost(missing && (lost || drafting) ? chosen : undefined);
      clear(
        repoSelect,
        lost
          ? el('option', { value: '', disabled: true }, '選んでください')
          : null,
        ...repos.map((r) => el('option', { value: r }, r)),
      );
      if (lost) repoSelect.value = '';
      else if (repos.includes(chosen)) repoSelect.value = chosen;
    },
    setAutonomy: (a: Autonomy) => (note.textContent = afterCreateNote(a)),
  };
  return form;
}
