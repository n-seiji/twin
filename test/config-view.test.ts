import { afterEach, expect, it, vi } from 'vitest';
import { mountKindEditor } from '../src/renderer/kind-editor';
import { setDefinitions } from '../src/renderer/kinds';
import {
  DEFAULT_DEFINITIONS,
  DEFINITIONS_CHANGED,
} from '../src/shared/definitions';
import { DEFAULT_CONFIG } from '../src/core/home';
import { mountConfig, type ConfigSlots } from '../src/renderer/config';
import { readinessProblem } from '../src/renderer/readiness';
import { CORE_STOPPED, type Overview } from '../src/shared/types';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

class Node extends EventTarget {
  value = '';
  disabled = false;
  textContent = '';
  hidden = false;
  children: Node[] = [];
  get valueAsNumber() {
    return this.value === '' ? NaN : Number(this.value);
  }
  setAttribute(_key: string, _value: string) {}
  append(child: Node) {
    this.children.push(child);
  }
  replaceChildren() {
    this.children = [];
  }
}

const makeOverview = (extra: Partial<Overview> = {}): Overview => ({
  config: { ...DEFAULT_CONFIG, repos: ['demo/app'] },
  home: '/demo',
  spentThisMonthUsd: 1,
  ...extra,
});

function setup() {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<Overview>();
  const saveConfig = vi.fn(() => pending.promise);
  const listeners: Record<string, (e: CustomEvent) => void> = {};
  vi.stubGlobal('window', {
    twin: { getAuthSettings: async () => ({}), saveConfig },
    addEventListener: (name: string, fn: (e: CustomEvent) => void) => {
      listeners[name] = fn;
    },
    dispatchEvent: (e: CustomEvent) => listeners[e.type]?.(e),
  });
  vi.stubGlobal('document', {
    createElement: () => new Node(),
    createTextNode: String,
  });
  const slots = {
    delegation: new Node(),
    budget: new Node(),
    repos: new Node(),
    agentApp: new Node(),
    home: new Node(),
    bar: new Node(),
  };
  const sidebar = new Node();
  let guide: string | undefined;
  mountConfig(slots as never as ConfigSlots, sidebar as never, (o) => {
    guide = readinessProblem([], o);
  });
  const [status, save] = slots.bar.children;
  const repos = slots.repos.children[1]!;
  const type = (value: string) => {
    repos.value = value;
    repos.dispatchEvent(new Event('input'));
  };
  return {
    monthly: slots.budget.children[1].children[0].children[1],
    run: slots.budget.children[1].children[1].children[1],
    pending,
    saveConfig,
    sidebar: sidebar.children[0]!,
    notice: sidebar.children[1]!,
    repos,
    save,
    status,
    type,
    guide: () => guide,
    update: (detail: Overview | { error: string }) =>
      window.dispatchEvent(new CustomEvent('twin:overview', { detail })),
  };
}

it('初回だけ確認中を表示し、再確認中は案内と本人名の表示を維持して費用を更新する', () => {
  const h = setup();
  const checking = makeOverview({ viewerPending: true });
  h.update(checking);
  expect(h.sidebar.textContent).toContain('gh 確認中');
  h.update(makeOverview({ viewerError: 'login' }));
  h.update({ ...checking, spentThisMonthUsd: 8 });
  expect(h.sidebar.textContent).toContain('gh 未ログイン');
  expect(h.sidebar.textContent).toContain('$8.00');
  expect(h.guide()).toContain('gh auth login');
  h.update(makeOverview({ viewerError: 'unknown' }));
  h.update(checking);
  expect(h.sidebar.textContent).toContain('gh 確認できず');
  expect(h.guide()).toContain('確認できませんでした');
  h.update(makeOverview({ viewer: 'demo' }));
  h.update(checking);
  expect(h.sidebar.textContent).toContain('@demo');
  expect(h.guide()).toBeUndefined();
});

it('保存の応答前に core が止まったら、保存できなかったと断定しない', async () => {
  const h = setup();
  h.update(makeOverview());
  h.type('demo/draft');
  h.save.dispatchEvent(new Event('click'));
  const message =
    '保存は済んでいる可能性があります。裏側の処理が止まりました。twin を終了して、もう一度開いてください';
  h.pending.reject(new Error(message));
  await vi.advanceTimersByTimeAsync(5000);
  expect(h.status.textContent).toBe(message);
  expect(h.repos.value).toBe('demo/draft');
  expect(h.save.disabled).toBe(false);
  expect(h.saveConfig).toHaveBeenCalledTimes(1);
  // もう保存できないので、押し直しても送らず、案内を残す
  h.save.dispatchEvent(new Event('click'));
  expect(h.saveConfig).toHaveBeenCalledTimes(1);
  expect(h.status.textContent).toBe(message);
  h.update({ error: CORE_STOPPED });
  expect(h.status.textContent).toBe(message);
});

it('保存中に書き足した値は未保存のまま残し、次の保存で渡す', async () => {
  const h = setup();
  h.update(makeOverview({ viewerError: 'login' }));
  h.type('demo/first');
  h.save.dispatchEvent(new Event('click'));
  h.type('demo/next');
  h.pending.resolve(
    makeOverview({
      config: { ...DEFAULT_CONFIG, repos: ['demo/first'] },
      viewerPending: true,
    }),
  );
  await h.pending.promise;
  await vi.advanceTimersByTimeAsync(5000);
  expect(h.repos.value).toBe('demo/next');
  expect(h.sidebar.textContent).toContain('gh 未ログイン');
  expect(h.status.textContent).toContain('保存していない');
  h.save.dispatchEvent(new Event('click'));
  expect(h.saveConfig).toHaveBeenLastCalledWith(
    expect.objectContaining({ repos: ['demo/next'] }),
  );
});

it('起動時にも編集中にも設定エラーを伝えて保存を止め、読み直せたら元の入力で再開する', () => {
  const h = setup();
  const error = 'config.yaml を直し、「GitHub から読み直す」を押してください。';
  h.update({ error });
  expect(h.guide()).toBe(error);
  expect(h.status.textContent).toBe(error);
  expect(h.repos.disabled).toBe(true);
  h.update(makeOverview({ viewer: 'demo' }));
  expect(h.status.textContent).toBe('');
  expect(h.repos.disabled).toBe(false);
  h.type('demo/next');
  h.update({ error });
  expect(h.save.disabled).toBe(true);
  h.update(makeOverview({ viewer: 'demo' }));
  expect(h.repos.value).toBe('demo/next');
  expect(h.save.disabled).toBe(false);
  expect(h.status.textContent).toContain('保存していない');
  expect(h.guide()).toBeUndefined();
});

it('保存できないときも入力を残し、同じ内容でもう一度保存できる', async () => {
  const h = setup();
  h.update(makeOverview());
  h.type('demo/draft');
  h.save.dispatchEvent(new Event('click'));
  const message =
    '設定（config.yaml）を保存できませんでした。ディスクの空き容量を増やしてください。';
  h.pending.reject(new Error(message));
  await vi.advanceTimersByTimeAsync(5000);
  expect(h.status.textContent).toBe(message);
  expect(h.repos.value).toBe('demo/draft');
  expect(h.save.disabled).toBe(false);
  h.save.dispatchEvent(new Event('click'));
  expect(h.saveConfig).toHaveBeenCalledTimes(2);
  expect(h.saveConfig).toHaveBeenLastCalledWith(
    expect.objectContaining({ repos: ['demo/draft'] }),
  );
});

it('集計できないときはゼロと表示せず、復旧したら案内を消す', () => {
  const h = setup();
  h.update(
    makeOverview({
      spentThisMonthUsd: null,
      costError: '読み取り権限を確認してください。',
    }),
  );
  expect(h.sidebar.textContent).toContain('今月 集計不能');
  expect(h.notice.textContent).toContain('読み取り権限');
  h.update(makeOverview());
  expect(h.sidebar.textContent).toContain('今月 $1.00');
  expect(h.notice.textContent).not.toContain('読み取り権限');
});

it('費用の案内が同じなら再読み込みや金額の変化だけで読み上げ直さない', () => {
  const h = setup();
  const update = vi.fn();
  let value = '';
  Object.defineProperty(h.notice, 'textContent', {
    get: () => value,
    set: (text: string) => {
      value = text;
      update(text);
    },
  });
  h.update(makeOverview());
  const costWarning = '読めない行が 1 件あり、多めに数えています。';
  h.update(makeOverview({ costWarning }));
  h.update(makeOverview({ costWarning, spentThisMonthUsd: 3 }));
  expect(update.mock.calls).toEqual([[costWarning]]);
});

it.each([
  ['repos', 'demo/app\n\n demo/ ', '「demo/」'],
  ['monthly', '', '1 か月'],
  ['monthly', '-1', '1 か月'],
  ['run', '', '1 回'],
  ['run', '0', '1 回'],
  ['run', '-1', '1 回'],
] as const)('%s の不正な入力 %s を残し、保存しない', (key, value, reason) => {
  const h = setup();
  h.update(makeOverview());
  h[key].value = value;
  h[key].dispatchEvent(new Event('input'));
  h.save.dispatchEvent(new Event('click'));
  expect(h.saveConfig).not.toHaveBeenCalled();
  expect(h.status.textContent).toContain(reason);
  expect(h[key].value).toBe(value);
  expect(h.save.disabled).toBe(false);
});

function kindEditor(twin: object) {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { twin }));
  class Field extends Node {
    dataset = {};
    classList = { toggle: vi.fn() };
    constructor(readonly tag: string) {
      super();
    }
    setAttribute(key: string, value: string) {
      if (key === 'value') this.value = value;
    }
    all(): Field[] {
      return [this, ...(this.children as Field[]).flatMap((c) => c.all())];
    }
  }
  vi.stubGlobal('document', {
    createElement: (tag: string) => new Field(tag),
    createTextNode: (textContent: string) =>
      Object.assign(new Field('text'), { textContent }),
  });
  const root = new Field('section');
  mountKindEditor(root as unknown as HTMLElement);
  const name = () => root.all().find((n) => n.tag === 'input')!;
  const save = () =>
    root
      .all()
      .find(
        (n) => n.tag === 'button' && n.children[0]?.textContent === '保存',
      )!;
  const type = (value: string) => {
    name().value = value;
    name().dispatchEvent(new Event('input'));
  };
  const shows = (text: string) =>
    root.all().some((n) => n.textContent?.includes(text));
  const press = (label: string) =>
    root
      .all()
      .find((n) => n.tag === 'button' && n.children[0]?.textContent === label)!
      .dispatchEvent(new Event('click'));
  return { root, name, save, type, shows, press };
}

it('種類の保存中に停止したら再送せず、続けて編集しても案内を残す', async () => {
  const pending = Promise.withResolvers<never>();
  const saveDefinitions = vi
    .fn(() => pending.promise)
    .mockRejectedValueOnce(new Error(DEFINITIONS_CHANGED));
  const { root, name, save, type, shows } = kindEditor({ saveDefinitions });
  type('下書き');
  save().dispatchEvent(new Event('click'));
  await vi.waitFor(() => expect(shows('読み直す')).toBe(true));
  save().dispatchEvent(new Event('click'));
  const message = '保存は済んでいる可能性があります。' + CORE_STOPPED;
  pending.reject(new Error(message));
  await pending.promise.catch(() => {});
  expect(name().value).toBe('下書き');
  const shown = () => root.all().some((n) => n.textContent === message);
  expect(shown()).toBe(true);
  // 読み直しても失敗し、下書きだけを失うので、もう勧めない
  expect(shows('読み直す')).toBe(false);
  type('下書きの続き');
  save().dispatchEvent(new Event('click'));
  expect(saveDefinitions).toHaveBeenCalledTimes(2);
  expect(shown()).toBe(true);
  expect(name().value).toBe('下書きの続き');
});

it('種類を読み直せなければ、下書きも待つ間の入力も捨てない', async () => {
  const reading = Promise.withResolvers<never>();
  const { press, name, save, type, shows } = kindEditor({
    saveDefinitions: async () => {
      throw new Error(DEFINITIONS_CHANGED);
    },
    definitions: () => reading.promise,
  });
  type('下書き');
  save().dispatchEvent(new Event('click'));
  await vi.waitFor(() => expect(shows('読み直す')).toBe(true));
  press('読み直す');
  type('待つ間の入力');
  reading.reject(new Error(CORE_STOPPED));
  await vi.waitFor(() => expect(shows(CORE_STOPPED)).toBe(true));
  expect(name().value).toBe('待つ間の入力');
});

it('ファイルに誤りがあって前の定義が返ったら、下書きを捨てない', async () => {
  const warning = 'definitions.yaml を使えません';
  const { press, name, save, type, shows } = kindEditor({
    saveDefinitions: async () => {
      throw new Error(DEFINITIONS_CHANGED);
    },
    definitions: async () => ({ definitions: DEFAULT_DEFINITIONS, warning }),
  });
  type('下書き');
  save().dispatchEvent(new Event('click'));
  await vi.waitFor(() => expect(shows('読み直す')).toBe(true));
  press('読み直す');
  await vi.waitFor(() => expect(shows(warning)).toBe(true));
  expect(name().value).toBe('下書き');
  expect(shows('読み直す')).toBe(true);
});

it('種類の保存では、優先度の基準も下書きのもとの版のまま返す', async () => {
  const defs = (urgent: string) => ({
    ...DEFAULT_DEFINITIONS,
    priority: { ...DEFAULT_DEFINITIONS.priority, urgent },
  });
  vi.stubGlobal('window', new EventTarget());
  setDefinitions({ definitions: defs('元の基準'), version: 'A' });
  const saveDefinitions = vi.fn(async (..._args: unknown[]) => {
    throw new Error('失敗');
  });
  const { save, type } = kindEditor({ saveDefinitions });
  type('下書き');
  setDefinitions({ definitions: defs('別の基準'), version: 'B' });
  save().dispatchEvent(new Event('click'));
  const [sent, base] = saveDefinitions.mock.calls[0]!;
  expect(base).toBe('A');
  expect(sent).toMatchObject({ priority: { urgent: '元の基準' } });
});
