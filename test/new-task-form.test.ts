import { afterEach, expect, it, vi } from 'vitest';
import { CORE_STOPPED } from '../src/shared/types';
import { newTaskForm } from '../src/renderer/new-task-form';

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const pending = Promise.withResolvers<{ id: string }>();
  const twin = {
    createTicket: vi.fn(() => pending.promise),
    adoptTicket: vi.fn(() => pending.promise),
  };
  const nodes: Record<string, ReturnType<typeof node>[]> = {};
  function node(tag: string) {
    const listeners: Record<string, (event: unknown) => void> = {};
    const item = {
      disabled: false,
      value: '',
      focus: vi.fn(),
      open: false,
      textContent: '',
      setAttribute: vi.fn((key: string, value: string) => {
        if (key === 'value') item.value = value;
        if (key === 'disabled') item.disabled = true;
      }),
      append: vi.fn((child: unknown) => {
        if (tag === 'select' && !item.value) {
          const option = child as { disabled: boolean; value: string };
          if (!option.disabled) item.value = option.value;
        }
        if (typeof child === 'string') item.textContent += child;
      }),
      replaceChildren() {
        if (tag === 'select') item.value = '';
      },
      contains: () => false,
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        listeners[type] = fn;
      },
      dispatch: (type: string, event: unknown = {}) => listeners[type]?.(event),
      click() {
        if (!this.disabled) this.dispatch('click');
      },
    };
    (nodes[tag] ??= []).push(item);
    return item;
  }
  const doc = node('document');
  vi.stubGlobal('document', {
    ...doc,
    createElement: node,
    createTextNode: String,
  });
  vi.stubGlobal('window', { twin });
  const deps = {
    refresh: vi.fn(() => new Promise<void>(() => {})),
    open: vi.fn(),
    start: vi.fn(),
    place: vi.fn(() => 'home'),
    replying: vi.fn(() => false),
  };
  const { root, keepSelection, setRepos } = newTaskForm(deps);
  root.open = true;
  const [title, issue] = nodes.input;
  const [body] = nodes.textarea;
  const [adopt, create] = nodes.button;
  title.value = '課題';
  body.value = '初稿';
  issue.value = 'demo/app#3';
  return {
    root,
    doc,
    summary: nodes.summary[0],
    status: nodes.span[0],
    buttons: nodes.button,
    keepSelection,
    setRepos,
    warning: nodes.p[0],
    repo: nodes.select[0],
    title,
    issue,
    body,
    adopt,
    create,
    deps,
    pending,
    twin,
  };
}

it.each(['作成', '既存'])(
  '%s の送信中に停止したらどちらのボタンでも再送せず案内を残す',
  async (kind) => {
    const { create, adopt, pending, status, twin, body } = setup();
    const creating = kind === '作成';
    const message =
      (creating ? 'Issue は作られている可能性があります。' : '') + CORE_STOPPED;
    (creating ? create : adopt).click();
    pending.reject(new Error(message));
    await pending.promise.catch(() => {});
    expect(status.textContent).toBe(message);
    create.click();
    adopt.click();
    expect(status.textContent).toBe(message);
    expect(twin.createTicket).toHaveBeenCalledTimes(creating ? 1 : 0);
    expect(twin.adoptTicket).toHaveBeenCalledTimes(creating ? 0 : 1);
    expect(body.value).toBe('初稿');
  },
);

it('作成中は対象欄を固定し、閉じずに一度だけ渡す。一覧が返る前に開いて着手する', async () => {
  const {
    root,
    doc,
    summary,
    repo,
    title,
    issue,
    body,
    adopt,
    create,
    deps,
    pending,
    twin,
  } = setup();
  create.click();
  expect(
    [repo, title, body, adopt, create].every((field) => field.disabled),
  ).toBe(true);
  create.click();
  adopt.click();
  expect(twin.createTicket).toHaveBeenCalledTimes(1);
  expect(twin.adoptTicket).not.toHaveBeenCalled();
  const preventDefault = vi.fn();
  summary.dispatch('click', { preventDefault });
  expect(preventDefault).toHaveBeenCalled();
  doc.dispatch('keydown', { key: 'Escape' });
  doc.dispatch('pointerdown');
  expect(root.open).toBe(true);
  pending.resolve({ id: 'demo/app#20' });
  await vi.waitFor(() =>
    expect(deps.start).toHaveBeenCalledWith('demo/app#20'),
  );
  expect(deps.refresh).toHaveBeenCalledOnce();
  expect(deps.refresh).toHaveBeenCalledBefore(deps.open);
  expect(deps.open).toHaveBeenCalledWith('demo/app#20');
  expect(root.open).toBe(false);
  expect([body.value, title.value, issue.value]).toEqual([
    '',
    '',
    'demo/app#3',
  ]);
  expect(
    [repo, title, body, adopt, create].some((field) => field.disabled),
  ).toBe(false);
});

it.each(['作成', '既存'])(
  '%s を任せられなければ入力を残して再送できる',
  async (kind) => {
    const { root, title, issue, body, adopt, create, deps, pending, status } =
      setup();
    const button = kind === '作成' ? create : adopt;
    button.click();
    expect((kind === '作成' ? body : issue).disabled).toBe(true);
    expect(create.disabled && adopt.disabled).toBe(true);
    pending.reject(new Error('403'));
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect([body.value, title.value, issue.value]).toEqual([
      '初稿',
      '課題',
      'demo/app#3',
    ]);
    expect(
      [title, body, issue, adopt, create].some((field) => field.disabled),
    ).toBe(false);
    expect(root.open).toBe(true);
    expect(status.textContent).toContain('403');
    expect(status.setAttribute).toHaveBeenCalledWith('role', 'status');
    expect(button.focus).toHaveBeenCalledOnce();
    expect(deps.open).not.toHaveBeenCalled();
    expect(deps.start).not.toHaveBeenCalled();
  },
);

it('既存の Issue を任せても、作成中の下書きを消さず、一覧を待たずに開く', async () => {
  const { adopt, issue, body, deps, pending, twin } = setup();
  adopt.click();
  pending.resolve({ id: 'demo/app#3' });
  await pending.promise;
  expect(twin.adoptTicket).toHaveBeenCalledWith('demo/app#3');
  expect(issue.value).toBe('');
  expect(body.value).toBe('初稿');
  expect(deps.refresh).toHaveBeenCalledBefore(deps.open);
  expect(deps.open).toHaveBeenCalledWith('demo/app#3');
  expect(deps.start).toHaveBeenCalledWith('demo/app#3');
});

it.each(['移動', '返答の数え中', '入力中'])(
  '%s なら着手だけして、本人が押したときに開く',
  async (state) => {
    const { create, root, deps, pending, status, buttons } = setup();
    create.click();
    if (state === '移動') deps.place.mockReturnValue('tickets:demo/app#3');
    if (state === '返答の数え中') deps.replying.mockReturnValue(true);
    if (state === '入力中')
      Object.assign(document, { activeElement: { tagName: 'TEXTAREA' } });
    pending.resolve({ id: 'demo/app#20' });
    await pending.promise;
    expect(deps.start).toHaveBeenCalledWith('demo/app#20');
    expect(deps.open).not.toHaveBeenCalled();
    expect(root.open).toBe(true);
    expect(status.textContent).toContain('demo/app#20 を作りました');
    buttons.at(-1)!.click();
    expect(deps.open).toHaveBeenCalledWith('demo/app#20');
    expect(root.open).toBe(false);
  },
);

it('別の欄へ移ったら、失敗してもフォーカスを奪わない', async () => {
  const { create, pending, status } = setup();
  create.click();
  Object.assign(document, { activeElement: { tagName: 'TEXTAREA' } });
  pending.reject(new Error('HTTP 403'));
  await pending.promise.catch(() => {});
  expect(status.textContent).toContain('HTTP 403');
  expect(create.focus).not.toHaveBeenCalled();
});

it('新しいチケットだけは一度一覧に載るまで選択を外さない', async () => {
  const { create, pending, keepSelection } = setup();
  const id = 'demo/app#20';
  create.click();
  pending.resolve({ id });
  await pending.promise;
  expect(keepSelection(id, [])).toBe(true);
  expect(keepSelection('demo/app#4', [])).toBe(false);
  expect(keepSelection(id, [{ id }])).toBe(true);
  expect(keepSelection(id, [])).toBe(false);
});

it('書きかけの宛先が対象から外れたら、別のリポジトリに変えず、選び直すまで作らない', () => {
  const { setRepos, repo, create, twin, warning, body } = setup();
  repo.value = 'demo/b';
  setRepos(['demo/app']);
  expect(repo.value).toBe('');
  expect(warning.textContent).toContain('demo/b');
  create.click();
  // 読み直しが続いても、選び直しを求めたまま
  setRepos(['demo/app']);
  create.click();
  expect(twin.createTicket).not.toHaveBeenCalled();
  expect(repo.focus).toHaveBeenCalled();
  expect(body.value).toBe('初稿');
  repo.value = 'demo/app';
  repo.dispatch('change');
  expect(warning.textContent).toBe('');
  setRepos(['demo/app']);
  create.click();
  expect(twin.createTicket).toHaveBeenCalledWith('demo/app', '課題', '初稿');
});

it('選ばずに戻したり、文を消したりしても、選び直すまで別のリポジトリにしない', () => {
  const { setRepos, repo, create, adopt, title, body, twin, warning } = setup();
  title.value = '';
  repo.value = 'demo/b';
  setRepos(['demo/app']);
  expect(warning.hidden).toBe(false);
  // 「選んでください」を選んだだけ
  repo.value = '';
  repo.dispatch('change');
  body.value = '';
  setRepos(['demo/app', 'demo/c']);
  expect(repo.value).toBe('');
  body.value = '書き直し';
  create.click();
  expect(twin.createTicket).not.toHaveBeenCalled();
  // 既存の Issue は、宛先の選択と関係なく任せられる
  adopt.click();
  expect(twin.adoptTicket).toHaveBeenCalledWith('demo/app#3');
});

it('一覧が空になっても下書きの宛先を知らせ、作成を止める', () => {
  const { setRepos, repo, create, twin, warning } = setup();
  setRepos(['demo/b']);
  setRepos([]);
  expect(repo.value).toBe('');
  expect(warning.textContent).toContain('demo/b');
  create.click();
  expect(twin.createTicket).not.toHaveBeenCalled();
});

it('外れた宛先が対象に戻ったら、元の宛先に戻す', () => {
  const { setRepos, repo, create, twin, warning } = setup();
  setRepos(['demo/b']);
  setRepos([]);
  setRepos(['demo/app', 'demo/b']);
  expect(repo.value).toBe('demo/b');
  expect(warning.textContent).toBe('');
  create.click();
  expect(twin.createTicket).toHaveBeenCalledWith('demo/b', '課題', '初稿');
});

it('書きかけが無ければ、宛先が外れても選び直しを求めない', () => {
  const { setRepos, repo, title, body, warning } = setup();
  title.value = '';
  body.value = ' ';
  repo.value = 'demo/b';
  setRepos(['demo/app']);
  expect(repo.value).toBe('demo/app');
  expect(warning.textContent).toBe('');
});

it.each([true, false])(
  '作成中の最後の一覧を応答後に反映する（成功 %s）',
  async (ok) => {
    const { setRepos, repo, create, twin, warning, pending, body } = setup();
    setRepos(['demo/b']);
    create.click();
    setRepos(['demo/b', 'demo/c']);
    setRepos(['demo/app']);
    expect(repo.value).toBe('demo/b');
    if (ok) pending.resolve({ id: 'demo/b#1' });
    else pending.reject(new Error('失敗'));
    await pending.promise.catch(() => {});
    expect(repo.value).toBe(ok ? 'demo/app' : '');
    expect(body.value).toBe(ok ? '' : '初稿');
    if (ok) expect(warning.textContent).toBe('');
    else {
      expect(warning.textContent).toContain('demo/b');
      create.click();
      expect(twin.createTicket).toHaveBeenCalledTimes(1);
    }
  },
);

it('欄を開いたら題の欄に入り、閉じたときは動かさない', () => {
  const { root, title } = setup();
  (root as unknown as { dispatch(type: string): void }).dispatch('toggle');
  expect(title.focus).toHaveBeenCalledTimes(1);
  root.open = false;
  (root as unknown as { dispatch(type: string): void }).dispatch('toggle');
  expect(title.focus).toHaveBeenCalledTimes(1);
});
