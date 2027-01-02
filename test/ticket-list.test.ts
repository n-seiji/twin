import * as kinds from '../src/renderer/kinds';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTicketListView } from '../src/renderer/ticket-list-view';
import {
  afterClose,
  TIDY_ACTIONS,
  createTicketActions,
} from '../src/renderer/ticket-tidy';
import { DEFAULT_ROUTES } from '../src/core/domain';
import {
  NOT_STARTED_TEXT,
  OWNER_WAIT_TEXT,
  barParts,
  buildTicketList,
  countsOf,
  type GroupId,
  type ListContext,
  type ListRow,
} from '../src/renderer/ticket-list';
import type { Stage, Ticket, TicketAsk } from '../src/shared/types';

// 2026-12-19 12:00（この環境の時刻）。「今日」は、この日の 0 時から 24 時
const NOW = new Date(2026, 11, 19, 12, 0).getTime();
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

const t = (n: number, stage: Stage, over: Partial<Ticket> = {}): Ticket => ({
  id: `me/app#${n}`,
  repo: 'me/app',
  number: n,
  title: `t${n}`,
  body: '',
  author: 'me',
  url: '',
  state: 'open',
  labels: [],
  stage,
  kind: 'feature',
  route: DEFAULT_ROUTES.feature,
  needsHuman: false,
  updatedAt: hoursAgo(1),
  ...over,
});

const ctx = (
  opts: {
    running?: string;
    queued?: string;
    ask?: (t: Ticket) => TicketAsk | undefined;
    ci?: string;
    escalationId?: (t: Ticket) => number | undefined;
    answeredNow?: (t: Ticket) => boolean;
  } = {},
): ListContext => ({
  runState: {
    active: [
      ...(opts.running
        ? [{ ticket: opts.running, phase: 'running' as const }]
        : []),
      ...(opts.queued
        ? [{ ticket: opts.queued, phase: 'queued' as const }]
        : []),
    ],
    last: {},
  },
  askOf: opts.ask ?? (() => undefined),
  escalationIdOf: opts.escalationId,
  answeredNow: opts.answeredNow,
  autoWaiting: new Map(opts.ci ? [[opts.ci, 'ci' as const]] : []),
  now: NOW,
});

const rowsIn = (
  tickets: Ticket[],
  id: GroupId,
  c: ListContext = ctx(),
): ListRow[] =>
  buildTicketList(tickets, c).find((g) => g.id === id)?.rows ?? [];
const numbers = (rows: ListRow[]) => rows.map((r) => r.ticket.number);

describe('buildTicketList: 組分け', () => {
  it('本人の返答待ちは「あなたの番」に入る', () => {
    const tickets = [t(1, 'review', { needsHuman: true }), t(2, 'problem')];
    expect(numbers(rowsIn(tickets, 'owner'))).toEqual([1]);
    expect(numbers(rowsIn(tickets, 'waiting'))).toEqual([2]);
  });

  it('動いているものと順番待ちは「動いている」に入る。要判断のラベルが残っていても、あなたの番にしない', () => {
    const tickets = [
      t(1, 'review', { needsHuman: true }),
      t(2, 'problem', { needsHuman: true }),
    ];
    const c = ctx({ running: 'me/app#1', queued: 'me/app#2' });
    expect(numbers(rowsIn(tickets, 'active', c))).toEqual([1, 2]);
    expect(rowsIn(tickets, 'owner', c)).toEqual([]);
  });

  it('開いていて、動いてもいなくて、本人も待っていないものは「待っている」に入る', () => {
    expect(numbers(rowsIn([t(1, 'review')], 'waiting'))).toEqual([1]);
  });

  it('完了したものと閉じたものは「最近終わった」に入る', () => {
    const tickets = [
      t(1, 'done'),
      t(2, 'review', { state: 'closed' }),
      t(3, 'done', { needsHuman: true }),
    ];
    expect(numbers(rowsIn(tickets, 'done')).sort()).toEqual([1, 2, 3]);
    expect(rowsIn(tickets, 'owner')).toEqual([]);
  });

  it('答えを投稿済みの返答待ちは、あなたの番にしない（待っているに、「返事済み」と出す）', () => {
    const answered = t(1, 'review', {
      needsHuman: true,
      answeredConsultation: 10,
    });
    expect(rowsIn([answered], 'owner')).toEqual([]);
    expect(rowsIn([answered], 'waiting')[0]!.line).toBe(
      '返事済み・止まっています',
    );
  });

  it('いまの相談が、答えた相談と違えば（別の場所で出た相談）、あなたの番のまま', () => {
    const other = t(1, 'review', {
      needsHuman: true,
      answeredConsultation: 10,
    });
    const c = ctx({ escalationId: () => 11 });
    expect(numbers(rowsIn([other], 'owner', c))).toEqual([1]);
  });

  it('答えを渡したばかりで、一覧の読み直しが追いついていない相談は、あなたの番から外す', () => {
    const waiting = t(1, 'review', { needsHuman: true });
    const c = ctx({ answeredNow: () => true });
    expect(rowsIn([waiting], 'owner', c)).toEqual([]);
  });

  it('組は あなたの番、動いている、待っている、最近終わった の順で、空の組は出さない', () => {
    const tickets = [
      t(1, 'done'),
      t(2, 'problem'),
      t(3, 'review', { needsHuman: true }),
      t(4, 'implementation'),
    ];
    const groups = buildTicketList(tickets, ctx({ running: 'me/app#4' }));
    expect(groups.map((g) => g.title)).toEqual([
      'あなたの番',
      '動いている',
      '待っている',
      '最近終わった',
    ]);
    expect(
      buildTicketList([t(1, 'problem')], ctx()).map((g) => g.title),
    ).toEqual(['待っている']);
  });

  it('組の中は repo と番号の順（更新で行が跳ばない）。終わったものだけ新しい順', () => {
    const tickets = [
      t(5, 'problem'),
      t(3, 'problem', { updatedAt: hoursAgo(0) }),
      t(2, 'problem', { repo: 'a/z', id: 'a/z#2' }),
      t(7, 'done', { updatedAt: hoursAgo(30) }),
      t(8, 'done', { updatedAt: hoursAgo(2) }),
    ];
    expect(rowsIn(tickets, 'waiting').map((r) => r.ticket.id)).toEqual([
      'a/z#2',
      'me/app#3',
      'me/app#5',
    ]);
    expect(numbers(rowsIn(tickets, 'done'))).toEqual([8, 7]);
  });

  it('番号は repo#n（owner なし）で出す', () => {
    expect(rowsIn([t(42, 'problem')], 'waiting')[0]!.label).toBe('app#42');
  });
});

describe('buildTicketList: 状態の 1 行', () => {
  const line = (tk: Ticket, c = ctx()) =>
    buildTicketList([tk], c)[0]!.rows[0]!.line;

  it('あなたの番は、聞かれていることを言う', () => {
    expect(
      line(
        t(1, 'review', { needsHuman: true }),
        ctx({
          ask: () => ({
            headline: 'PR #29 をマージしてよいか',
            reason: 'merge',
          }),
        }),
      ),
    ).toBe('PR #29 をマージしてよいか');
  });

  it('見出しがまだ無いときは、相談の種類の名前。相談がまだ読めていないときは、返事を待っていると言う', () => {
    const tk = t(1, 'review', { needsHuman: true });
    expect(
      line(tk, ctx({ ask: () => ({ headline: '', reason: 'merge' }) })),
    ).toBe('マージの確認');
    expect(line(tk)).toBe(OWNER_WAIT_TEXT);
  });

  it('動いているものは、画面が実行の記録から出すので空。順番待ちはそう言う', () => {
    expect(line(t(1, 'review'), ctx({ running: 'me/app#1' }))).toBe('');
    expect(line(t(1, 'review'), ctx({ queued: 'me/app#1' }))).toBe(
      '順番を待っています',
    );
  });

  it('待っているものは、段階と時間を言う。CI 待ちならそう言う。種類が決まっていなければ、まだ始めていない', () => {
    expect(line(t(1, 'review'))).toBe('レビューで止まっています・1 時間前');
    expect(line(t(1, 'review'), ctx({ ci: 'me/app#1' }))).toBe('CI の結果待ち');
    expect(line(t(1, 'problem', { kind: undefined }))).toBe(NOT_STARTED_TEXT);
  });

  it('終わったものは、完了と時間を言う。Issue が開いたままなら、そう言う', () => {
    expect(line(t(1, 'done', { state: 'closed' }))).toBe('完了・1 時間前');
    expect(line(t(1, 'done'))).toBe('完了・Issue は開いたまま・1 時間前');
  });
});

describe('buildTicketList: 閉じた PR の相談の副題', () => {
  it('閉じた PR のマージ確認は、事実を言う。あなたの番のまま数える', () => {
    const tk = t(1, 'review', { needsHuman: true });
    const c: ListContext = {
      ...ctx({
        ask: () => ({ headline: 'PR #14 をマージしてよいか', reason: 'merge' }),
      }),
      closedPrOf: () => 14,
    };
    const rows = buildTicketList([tk], c);
    expect(rows[0]!.id).toBe('owner');
    expect(rows[0]!.rows[0]!.line).toBe('PR #14 は閉じられています');
    expect(countsOf([tk], c).owner).toBe(1);
  });

  it('閉じた PR と分からなければ、今の見出しのまま', () => {
    const tk = t(1, 'review', { needsHuman: true });
    const c: ListContext = {
      ...ctx({
        ask: () => ({ headline: 'PR #14 をマージしてよいか', reason: 'merge' }),
      }),
      closedPrOf: () => undefined,
    };
    expect(buildTicketList([tk], c)[0]!.rows[0]!.line).toBe(
      'PR #14 をマージしてよいか',
    );
  });
});

describe('buildTicketList: 行の操作', () => {
  const run = (tk: Ticket, c = ctx()) =>
    buildTicketList([tk], c)[0]!.rows[0]!.run;

  it('動いているものは止める、順番待ちは順番から外す', () => {
    expect(run(t(1, 'review'), ctx({ running: 'me/app#1' }))).toBe('stop');
    expect(run(t(1, 'review'), ctx({ queued: 'me/app#1' }))).toBe('unqueue');
  });

  it('まだ課題の段階のものは始める。進んでいるもの、答えを投稿済みのものは続きを進める', () => {
    expect(run(t(1, 'problem'))).toBe('start');
    expect(run(t(1, 'review'))).toBe('resume');
    expect(
      run(t(1, 'problem', { needsHuman: true, answeredConsultation: 10 })),
    ).toBe('resume');
  });

  it('あなたの番と終わったものは、行から動かさない（先に答える、終わっている）', () => {
    expect(run(t(1, 'review', { needsHuman: true }))).toBeUndefined();
    expect(run(t(1, 'done'))).toBeUndefined();
  });
});

describe('countsOf と barParts（ホームの上の帯）', () => {
  it('あなたの番、動いている、今日終わった を、一覧の組と同じ数え方で数える', () => {
    const tickets = [
      t(1, 'review', { needsHuman: true }),
      t(2, 'review', { needsHuman: true }),
      t(3, 'implementation'),
      t(4, 'problem'),
      t(5, 'done', { state: 'closed', closedAt: hoursAgo(1) }),
      t(6, 'done', { state: 'closed', closedAt: hoursAgo(48) }),
      t(7, 'done', { updatedAt: hoursAgo(2) }),
      t(8, 'done', { state: 'closed', closedAt: hoursAgo(3) }),
    ];
    const c = ctx({ running: 'me/app#3', queued: 'me/app#4' });
    expect(countsOf(tickets, c)).toEqual({
      owner: 2,
      active: 2,
      doneToday: 2,
    });
    expect(countsOf(tickets, c).owner).toBe(rowsIn(tickets, 'owner', c).length);
  });

  it('日付をまたいだ昨日の終わりは、今日終わったに数えない', () => {
    const justBeforeMidnight = new Date(2026, 11, 18, 23, 59).toISOString();
    expect(
      countsOf(
        [t(1, 'done', { state: 'closed', closedAt: justBeforeMidnight })],
        ctx(),
      ).doneToday,
    ).toBe(0);
  });

  it('1 週間前に閉じた Issue に今日コメントが付いても（updatedAt が今日）、今日終わったに数えない', () => {
    const old = t(1, 'done', {
      state: 'closed',
      closedAt: hoursAgo(24 * 7),
      updatedAt: hoursAgo(1),
    });
    expect(countsOf([old], ctx()).doneToday).toBe(0);
  });

  it('0 件の部分は出さない。全部 0 なら帯を出さない（空）', () => {
    expect(barParts({ owner: 3, active: 1, doneToday: 2 })).toEqual([
      { id: 'owner', text: 'あなたの番 3 件' },
      { id: 'active', text: '動いている 1 件' },
      { id: 'done', text: '今日終わった 2 件' },
    ]);
    expect(barParts({ owner: 0, active: 2, doneToday: 0 })).toEqual([
      { id: 'active', text: '動いている 2 件' },
    ]);
    expect(barParts({ owner: 0, active: 0, doneToday: 0 })).toEqual([]);
  });
});

describe('一覧を描き直したあとのキーボード操作', () => {
  afterEach(() => vi.unstubAllGlobals());

  const id = 'me/app#4';
  const trigger = 'menu:' + id;
  // 内容を変えて行が実際に作り直される場面で、フォーカスの復元を確かめる。
  const changed = () => [t(4, 'implementation', { title: '更新後' })];
  const resume = trigger + ':続きを進める';

  // 窓が背面だと activeElement は残るが、:focus-visible は外れ、focusin も来ない。
  function setup() {
    const doc = { activeElement: undefined as Node | undefined };
    const state = {
      foreground: true,
      keyboard: true,
      top: 20,
      disabled: '',
      live: '実行中',
    };
    const scroll = vi.fn();
    class Node {
      children: Node[] = [];
      attrs = new Map<string, string>();
      remove() {
        const parent = this.closest('.tl-head') as Node;
        parent.children = parent.children.filter((n) => n !== this);
      }
      dataset = { focus: '' };
      className = '';
      classList = {
        toggle: (name: string, on: boolean) => {
          const classes = new Set(this.className.split(' '));
          if (on) classes.add(name);
          else classes.delete(name);
          this.className = [...classes].join(' ');
        },
      };
      replaceWith(next: Node) {
        const i = root.children.indexOf(this);
        if (i < 0) throw new Error('行が見つかりません');
        if (doc.activeElement && this.contains(doc.activeElement))
          doc.activeElement = undefined;
        root.children[i] = next;
      }
      set textContent(value: string) {
        this.children = [new Node('#', value)];
      }

      listeners: Record<
        string,
        (e: { target: Node; currentTarget?: Node }) => void
      > = {};
      top = state.top;
      constructor(
        readonly tag: string,
        readonly text = '',
      ) {}
      get textContent(): string {
        return this.text + this.children.map((c) => c.textContent).join('');
      }
      append(child: Node) {
        this.children.push(child);
      }
      replaceChildren() {
        this.children = [];
        doc.activeElement = undefined;
      }
      setAttribute(key: string, value: string) {
        this.attrs.set(key, value);
        if (key === 'data-focus') this.dataset.focus = value;
      }
      addEventListener(
        event: string,
        f: (e: { target: Node; currentTarget?: Node }) => void,
      ) {
        this.listeners[event] = f;
      }
      getBoundingClientRect() {
        return { top: this.top, bottom: this.top + 20 };
      }
      closest(selector: string) {
        if (selector === '.tl-head')
          return root
            .querySelectorAll('div')
            .find((c) => c.className === 'tl-head' && c.contains(this));
        return { getBoundingClientRect: () => ({ top: 0, bottom: 100 }) };
      }
      matches(selector: string) {
        return (
          selector === ':focus-visible' &&
          doc.activeElement === this &&
          state.foreground &&
          state.keyboard
        );
      }
      contains(node: Node): boolean {
        return node === this || this.children.some((c) => c.contains(node));
      }
      querySelectorAll(tag: string): Node[] {
        return this.children.flatMap((c) => [
          ...(c.tag === tag ||
          c.className.split(' ').some((name) => tag === '.' + name)
            ? [c]
            : []),
          ...c.querySelectorAll(tag),
        ]);
      }
      querySelector(selector: string) {
        if (selector === '.tl-menu')
          return this.querySelectorAll('div').find(
            (c) => c.className === 'tl-menu',
          );
        const key = selector.split('"')[1];
        return this.querySelectorAll('button').find(
          (c) =>
            c.dataset.focus === key &&
            !(selector.includes(':not(:disabled)') && state.disabled === key),
        );
      }
      focus() {
        if (this.dataset.focus === state.disabled) return;
        doc.activeElement = this;
        if (state.foreground) root.listeners.focusin?.({ target: this });
      }
      scrollIntoView(options: ScrollIntoViewOptions) {
        scroll(this.className, options);
      }
    }
    vi.stubGlobal('window', { innerHeight: 100 });
    vi.stubGlobal('CSS', { escape: (key: string) => key });
    vi.stubGlobal(
      'document',
      Object.assign(doc, {
        hasFocus: () => state.foreground,
        createElement: (tag: string) => new Node(tag),
        createTextNode: (text: string) => new Node('#', text),
        addEventListener: vi.fn(),
      }),
    );
    const cancel = vi.fn();
    const warm = vi.fn(() => cancel);
    const actions = createTicketActions({
      tidied: () => {},
      closed: vi.fn(),
      setKind: vi.fn(),
      paneOf: () => undefined,
      redrawList: vi.fn(),
      refresh: vi.fn(),
    });
    vi.spyOn(actions, 'pendingTidy').mockImplementation((ticket) =>
      state.disabled === 'menu:' + ticket ? TIDY_ACTIONS[0] : undefined,
    );
    const select = vi.fn();
    const view = createTicketListView({
      warm,
      select,
      start: vi.fn(),
      stop: vi.fn(),
      actions,
      liveLine: () => state.live,
    });
    const root = view.root as unknown as Node;
    const render = (
      tickets = [t(4, 'implementation')],
      context = ctx(),
      selected?: string,
    ) =>
      view.render({
        groups: buildTicketList(tickets, context),
        selected,
      });
    const button = (key: string) =>
      root.querySelectorAll('button').find((b) => b.dataset.focus === key)!;
    render();
    button(trigger).listeners.click({
      target: button(trigger),
      currentTarget: button(trigger),
    });
    return {
      render,
      select,
      root,
      warm,
      cancel,
      button,
      state,
      scroll,
      keydown: () => {
        state.keyboard = true;
        root.listeners.keydown?.({ target: doc.activeElement! });
      },
      focused: () => doc.activeElement?.dataset.focus,
    };
  }

  it('行をキーで開いたときだけ面にフォーカスを移すよう伝える', () => {
    const { button, select } = setup();
    const target = button('row:' + id);
    class Click {
      target = target;
      constructor(readonly detail: number) {}
    }
    vi.stubGlobal('MouseEvent', Click);
    target.listeners.click(new Click(0));
    expect(select).toHaveBeenLastCalledWith(id, true);
    target.listeners.click(new Click(1));
    expect(select).toHaveBeenLastCalledWith(id, false);
    // 「閉じる」の Enter を押し続けても、戻った行で開き直さない
    const preventDefault = vi.fn();
    target.listeners.keydown({ key: 'Enter', repeat: false, preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
    target.listeners.keydown({ key: 'Enter', repeat: true, preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
  });

  it('メニューを閉じても開いても、操作した行と隣の行を作り直さない', () => {
    const { button, render } = setup();
    render([t(4, 'implementation'), t(5, 'implementation')]);
    const row = button('row:' + id);
    const other = button('row:me/app#5');
    for (const open of ['false', 'true']) {
      const control = button(trigger);
      control.listeners.click({ target: control, currentTarget: control });
      expect(button(trigger).attrs.get('aria-expanded')).toBe(open);
      expect(button('row:' + id) === row).toBe(true);
      expect(button('row:me/app#5') === other).toBe(true);
    }
  });

  it('同じ内容の更新と選択では行を保ち、実行を始めた行だけを入れ替える', () => {
    const { button, render } = setup();
    const list = () => [t(4, 'implementation'), t(5, 'implementation')];
    render(list());
    const first = button('row:' + id);
    const second = button('row:me/app#5');
    render(list());
    expect(button('row:' + id) === first).toBe(true);
    render(list(), ctx(), id);
    expect(button('row:' + id) === first).toBe(true);
    expect(first.attrs.get('aria-pressed')).toBe('true');
    expect(first.className.split(' ')).toContain('sel');
    render(list(), ctx(), 'me/app#5');
    expect(first.attrs.get('aria-pressed')).toBe('false');
    expect(second.attrs.get('aria-pressed')).toBe('true');
    expect(first.className.split(' ')).not.toContain('sel');
    expect(second.className.split(' ')).toContain('sel');
    render(list(), ctx({ running: id }));
    expect(button('row:' + id) === first).toBe(false);
    expect(button('row:me/app#5') === second).toBe(true);
    expect(button(resume)).toBeUndefined();
  });

  it('絞り込みを戻すと同じ行を使い、消えた課題にはメニューを残さない', () => {
    const { button, render } = setup();
    const row = button('row:' + id);
    for (const key of ['filter:owner', 'filter:all']) {
      const b = button(key);
      b.listeners.click({ target: b });
    }
    expect(button('row:' + id) === row).toBe(true);
    expect(button(resume)).toBeUndefined();
    render([]);
    expect(button(trigger)).toBeUndefined();
    render();
    expect(button(resume)).toBeUndefined();
  });

  it('初めて段階を開くと現在の段階があり、行を作り直しても開いたまま', () => {
    const { root, button, render } = setup();
    const stages = () => button('stages:' + id);
    const open = stages();
    open.listeners.click({ target: open, currentTarget: open });
    expect(
      root.querySelectorAll('.tl-step-name').map((n) => n.textContent),
    ).toContain('実装');
    render(changed());
    expect(stages()).not.toBe(open);
    expect(stages().attrs.get('aria-expanded')).toBe('true');
    expect(root.querySelectorAll('.expanded')).toHaveLength(1);
    expect(
      root.querySelectorAll('.tl-step-name').map((n) => n.textContent),
    ).toContain('実装');
  });
  it('種類の定義だけが変わったときも行を作り直す', () => {
    const { button, render } = setup();
    const row = button('row:' + id);
    const spy = vi.spyOn(kinds, 'currentKinds').mockReturnValue([]);
    try {
      render();
      expect(button('row:' + id) === row).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
  it('直接更新された一言が元に戻ったら、行と開いた段階の両方に反映する', () => {
    const { root, button, render, state } = setup();
    const running = () => render(undefined, ctx({ running: id }));
    running();
    const row = button('row:' + id);
    const open = button('stages:' + id);
    open.listeners.click({ target: open, currentTarget: open });
    const lines = () => root.querySelectorAll('.live-line');
    for (const n of lines()) n.textContent = '前の文';
    running();
    expect(lines().map((n) => n.textContent)).toEqual([state.live, state.live]);
    state.live = '調べています';
    running();
    expect(button('row:' + id) === row).toBe(true);
    expect(lines().map((n) => n.textContent)).toEqual([state.live, state.live]);
  });
  it('同じ内容の更新や隣の行の差し替えでは先読みとフォーカスを保つ', () => {
    const { render, button, warm, cancel, focused } = setup();
    const list = (title: string) => [
      t(4, 'implementation'),
      t(5, 'implementation', { title }),
    ];
    render(list('前'));
    const filter = button('filter:all');
    const row = button('row:' + id);
    row.focus();
    row.listeners.focus({ target: row, currentTarget: row });
    render(list('前'));
    render(list('後'));
    expect(cancel).not.toHaveBeenCalled();
    expect(warm).toHaveBeenCalledOnce();
    expect(button('filter:all') === filter).toBe(true);
    expect(button('row:me/app#5').textContent).toContain('後');
    expect(focused()).toBe('row:' + id);
    render([]);
    expect(cancel).toHaveBeenCalledOnce();
  });
  it.each([
    ['pointerenter', 'pointerleave'],
    ['focus', 'blur'],
    ['focus', 'render'],
    ['pointerenter', 'render'],
  ])('%s から %s で先読みの予約を取り消す', (enter, leave) => {
    const { warm, cancel, button, render } = setup();
    const row = button('row:' + id);
    row.listeners[enter]({ target: row });
    expect(warm).toHaveBeenCalledOnce();
    if (leave === 'render') render(changed());
    else row.listeners[leave]({ target: row });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each([
    '開く',
    '続きを進める',
    '完了にして閉じる',
    'やらないで閉じる',
    '任せるのをやめる',
  ])('別の窓に移って 2 回更新されても同じチケットの「%s」に戻る', (label) => {
    const { button, state, render, focused } = setup();
    const key = trigger + ':' + label;
    button(key).focus();
    state.foreground = false;
    render([t(3, 'implementation'), t(4, 'implementation')]);
    render();
    expect(focused()).toBe(key);
  });

  it('操作が無効になったら行の「…」に戻る', () => {
    const { button, state, render, focused } = setup();
    button(resume).focus();
    state.disabled = resume;
    render(changed());
    expect(focused()).toBe(trigger);
  });

  it('片付けの間に「…」が押せなくなったら、同じ行の段階のボタンに戻る', () => {
    const { button, state, render, focused } = setup();
    button(trigger).focus();
    state.disabled = trigger;
    render();
    expect(button('row:' + id).textContent).toContain(
      TIDY_ACTIONS[0]!.progress,
    );
    expect(focused()).toBe('stages:' + id);
  });

  it('「続きを進める」が「止める」に替わったら行の「…」に戻る', () => {
    const { button, render, focused } = setup();
    button(resume).focus();
    render(undefined, ctx({ running: id }));
    expect(focused()).toBe(trigger);
  });

  it.each([true, false])(
    '段階の矢印をマウスで押してから同じボタンでキーを使う（窓が前面 %s）',
    (foreground) => {
      const { button, state, keydown, render, focused } = setup();
      const key = 'stages:' + id;
      state.keyboard = false;
      button(key).focus();
      keydown();
      state.foreground = foreground;
      render(changed());
      expect(focused()).toBe(key);
    },
  );

  it('マウスで押したときは輪を出さない', () => {
    const { button, state, render, focused } = setup();
    state.keyboard = false;
    button(resume).focus();
    render(changed());
    expect(focused()).toBeUndefined();
  });

  it('見えていた操作が枠外に動いたときだけ最寄りの端へ送る', () => {
    const { button, state, render, scroll } = setup();
    button(resume).focus();
    render();
    expect(scroll).not.toHaveBeenCalled();
    state.top = 200;
    render(changed());
    expect(scroll).toHaveBeenCalledWith('tl-head', { block: 'nearest' });
    render();
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it('行が消えたら、同じ行が戻ってもメニューを開かない', () => {
    const { button, render } = setup();
    render([]);
    render();
    expect(button(resume)).toBeUndefined();
  });
});

describe('片付け中の表示', () => {
  it.each(['completed', 'not_planned'] as const)(
    '閉じた後に一覧を読めなくても、ホームの数と一覧に反映する（%s）',
    async (reason) => {
      const first = t(1, 'review', { needsHuman: true });
      const second = t(2, 'review', { needsHuman: true });
      let tickets = [first, second];
      const counts: number[] = [];
      const actions = createTicketActions({
        tidied: () => {},
        closed: (ticket, why) => {
          tickets = afterClose(tickets, ticket, why);
          counts.push(countsOf(tickets, ctx()).owner);
        },
        setKind: vi.fn(),
        paneOf: () => undefined,
        redrawList: vi.fn(),
        refresh: async () => {
          throw new Error('読み直せません');
        },
      });
      expect(countsOf(tickets, ctx()).owner).toBe(2);
      const result = t(1, 'done', {
        state: 'closed',
        closedAt: hoursAgo(0),
        updatedAt: hoursAgo(0),
      });
      const action = {
        ...TIDY_ACTIONS[reason === 'completed' ? 0 : 1]!,
        run: async () => result,
      };
      await expect(
        actions.runTidy(first.id, action, expect.fail),
      ).rejects.toThrow('読み直せません');
      expect(counts).toEqual([1]);
      expect(tickets).toEqual(
        reason === 'completed' ? [result, second] : [second],
      );
      expect(countsOf(tickets, ctx()).doneToday).toBe(
        reason === 'completed' ? 1 : 0,
      );
    },
  );

  it('押したチケットだけ処理中にして、成功後の読み直しまで二重に送らない', async () => {
    const work = Promise.withResolvers<void>();
    const reload = Promise.withResolvers<void>();
    const events: string[] = [];
    const action = {
      ...TIDY_ACTIONS[0]!,
      run: async () => {
        events.push('送る');
        await work.promise;
        return t(1, 'done', { state: 'closed' });
      },
    };
    let pane = { redrawActions: () => events.push('古い面') };
    const actions = createTicketActions({
      tidied: () => {},
      closed: vi.fn(),
      setKind: async () => {},
      paneOf: () => pane,
      redrawList: () =>
        events.push(actions.pendingTidy('a')?.progress ?? '元に戻す'),
      refresh: async () => {
        events.push('読み直す');
        await reload.promise;
      },
    });
    const done = actions.runTidy('a', action, expect.fail);
    await actions.runTidy('a', action, expect.fail);
    expect(events).toEqual(['閉じています…', '古い面', '送る']);
    expect(actions.pendingTidy('b')).toBeUndefined();
    work.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(events.at(-1)).toBe('読み直す');
    expect(actions.pendingTidy('a')).toBe(action);
    pane = { redrawActions: () => events.push('今の面') };
    reload.resolve();
    await done;
    expect(events.slice(-2)).toEqual(['元に戻す', '今の面']);
    expect(actions.pendingTidy('a')).toBeUndefined();
  });

  it.each([false, true])(
    '読み直しが終わる前に理由を出す。閉じた後の印だけ失敗した場合は操作を戻さない（閉じた=%s）',
    async (closed) => {
      const result = Promise.withResolvers<Ticket & { labelError?: string }>();
      const reload = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      const events: string[] = [];
      let opened = false;
      const actions = createTicketActions({
        tidied: () => {},
        closed: vi.fn(),
        setKind: async () => {},
        redrawList: () =>
          events.push(actions.pendingTidy('a')?.progress ?? '一覧を戻す'),
        paneOf: () =>
          opened ? { redrawActions: () => events.push('面を戻す') } : undefined,
        refresh: async () => {
          events.push('読み直す');
          started.resolve();
          await reload.promise;
        },
      });
      const action = { ...TIDY_ACTIONS[0]!, run: () => result.promise };
      const done = actions.runTidy('a', action, (reason) =>
        events.push(reason),
      );
      opened = true;
      if (closed)
        result.resolve({
          ...t(1, 'done', { state: 'closed' }),
          labelError: '印の削除に失敗',
        });
      else result.reject(new Error('通信できません'));
      await started.promise;
      if (closed) {
        expect(events).toEqual(['閉じています…', '印の削除に失敗', '読み直す']);
        expect(actions.pendingTidy('a')).toBe(action);
      } else {
        expect(events).toEqual([
          '閉じています…',
          '一覧を戻す',
          '面を戻す',
          '通信できません',
          '読み直す',
        ]);
        expect(actions.pendingTidy('a')).toBeUndefined();
      }
      reload.resolve();
      await done;
      if (closed) expect(events.slice(-2)).toEqual(['一覧を戻す', '面を戻す']);
      expect(actions.pendingTidy('a')).toBeUndefined();
    },
  );

  it('種類を変える途中で面を開き直しても二重に送らない。失敗後は今の面で選び直せる', async () => {
    const result = Promise.withResolvers<void>();
    const events: string[] = [];
    const sends: string[] = [];
    let pane = { redrawActions: () => events.push('古い面') };
    const actions = createTicketActions({
      tidied: () => {},
      closed: vi.fn(),
      setKind: async (_, kind) => {
        sends.push(kind);
        if (kind === 'docs') await result.promise;
      },
      redrawList: () => {},
      paneOf: () => pane,
      refresh: async () => {
        events.push('読み直す');
      },
    });
    const first = actions.changeKind('a', 'docs');
    pane = {
      redrawActions: () => events.push(actions.pendingKind('a') ?? '今の種類'),
    };
    await actions.changeKind('a', 'feature');
    expect(actions.pendingKind('a')).toBe('docs');
    expect(actions.pendingKind('b')).toBeUndefined();
    expect(sends).toEqual(['docs']);
    result.reject(new Error('HTTP 403'));
    await expect(first).rejects.toThrow('HTTP 403');
    expect(events).toEqual(['古い面', '今の種類']);
    await actions.changeKind('a', 'feature');
    expect(sends).toEqual(['docs', 'feature']);
    expect(events.slice(-3)).toEqual(['feature', '読み直す', '今の種類']);
  });
});
