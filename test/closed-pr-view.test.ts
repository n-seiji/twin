import * as kinds from '../src/renderer/kinds';
import { mountHome } from '../src/renderer/home-view';
import {
  ticketPane,
  type PaneArgs,
  type PaneConsult,
} from '../src/renderer/ticket-pane';
import { restoreFocus } from '../src/renderer/dom';
import { createTicketActions } from '../src/renderer/ticket-tidy';
import { beforeEach, expect, it, vi } from 'vitest';
import { closedPrOf } from '../src/renderer/closed-pr';
import { createConsultLoader } from '../src/renderer/consult-loader';
import * as cv from '../src/renderer/consult-view';
import { CLOSED_PR_LINE, createReplyFlow } from '../src/renderer/reply-flow';

// DOM の無い環境で、閉じた PR の相談の画面の動き（ボタン、送る直前の読み直し、読み直しの記憶）だけを確かめる最小の偽の DOM
class N {
  children: N[] = [];
  dataset: Record<string, string> = {};
  className = '';
  attrs: Record<string, string> = {};
  ls: Record<string, (e: unknown) => void> = {};
  parentNode?: N;
  removed = 0;
  get childNodes() {
    return this.children;
  }
  get firstChild() {
    return this.children[0];
  }
  get dateTime() {
    return this.attrs.datetime;
  }
  querySelector(tag: string) {
    return this.all((n) => n.tag === tag)[0];
  }
  querySelectorAll(selector: string) {
    if (selector === '.pr-meta time') return this.all((n) => n.tag === 'time');
    return this.all((n) => n.tag === 'button' || n.tag === 'summary');
  }
  closest() {
    return null;
  }
  contains(node: N): boolean {
    return this === node || this.children.some((c) => c.contains(node));
  }
  open = false;
  _t = '';
  constructor(public tag: string) {}
  append(...c: N[]) {
    for (const child of c) {
      child.parentNode?.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
    }
  }
  prepend(...c: N[]) {
    const rest = this.children;
    this.children = [];
    this.append(...c);
    this.children.push(...rest);
  }
  removeChild(child: N) {
    this.children.splice(this.children.indexOf(child), 1);
    child.parentNode = undefined;
    child.removed++;
  }
  insertBefore(child: N, before: N) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.children.splice(this.children.indexOf(before), 0, child);
  }
  replaceChildren(...next: N[]) {
    while (this.firstChild) this.removeChild(this.firstChild);
    this.append(...next);
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  addEventListener(k: string, f: (e: unknown) => void) {
    this.ls[k] = f;
  }
  get textContent(): string {
    return this._t + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this._t = v;
  }
  set disabled(v: boolean) {
    if (v) this.attrs.disabled = '';
    else delete this.attrs.disabled;
  }
  all(f: (n: N) => boolean): N[] {
    return [
      ...(f(this) ? [this] : []),
      ...this.children.flatMap((c) => c.all(f)),
    ];
  }
  click() {
    if (!('disabled' in this.attrs)) this.ls.click?.({ target: this });
  }
}

const pr = (n: number, state: string) =>
  ({
    repo: 'me/app',
    number: n,
    title: `p${n}`,
    url: `https://github.com/me/app/pull/${n}`,
    state,
    body: '',
    additions: n,
    deletions: 1,
    changedFiles: 1,
    checks: 'none',
    updatedAt: 'x',
  }) as never;
const body = [
  '**PR をマージしてよいか**',
  '#### 質問',
  'q',
  '#### 選択肢',
  '1. マージする',
  '   - 選ぶと: x',
  '2. マージしないで終える',
  '   - 選ぶと: そのまま',
  '3. 直してほしい点を書く',
  '   - 入力が必要: 指摘',
  '#### 見てほしいもの',
  '- [t](https://github.com/me/app/pull/14/files)',
].join('\n');
const esc = {
  id: 5,
  author: 'o',
  body,
  url: '',
  createdAt: '2026-12-01T00:00:00Z',
  byTwin: true,
  marker: { kind: 'escalation', attrs: { reason: 'merge' } },
  thumbsUp: 0,
  thumbsDown: 0,
} as never;
const tk = (n: number) =>
  ({
    id: `me/app#${n}`,
    repo: 'me/app',
    number: n,
    title: `t${n}`,
    state: 'open',
    stage: 'review',
    route: ['problem', 'review', 'done'],
    needsHuman: true,
    updatedAt: 'u',
    labels: [],
    url: '',
    body: '',
  }) as never;

// oxlint-disable-next-line typescript/no-explicit-any
let api: any;
const tick = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  api = {
    answerTicket: vi.fn(async () => ({})),
    closeTicket: vi.fn(async () => ({})),
    releaseTicket: vi.fn(async () => ({})),
    getTicket: vi.fn(),
  };
  vi.stubGlobal('HTMLElement', N);
  vi.stubGlobal('document', {
    addEventListener: vi.fn(),
    createElement: (t: string) => new N(t),
    createTextNode: (s: string) => {
      const n = new N('#');
      n._t = s;
      return n;
    },
  });
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      twin: api,
      confirm: () => true,
      alert: vi.fn(),
    }),
  );
});

const setup = async (prState: (id: string) => string, ids = [13]) => {
  const tickets = ids.map(tk);
  const t = tickets[0]!;
  api.getTicket.mockImplementation(async (id: string) => ({
    ticket: tickets.find((x) => x.id === id),
    comments: [esc],
    pullRequests: [pr(14, prState(id))],
    pullRequestErrors: [],
  }));
  const loader = createConsultLoader({
    getTicket: (t, onMerge) => api.getTicket(t.id, onMerge),
    tickets: () => tickets,
    runState: () => ({ active: [], last: {} }) as never,
    changed() {},
    loaded() {},
  });
  loader.loadDetails();
  await tick();
  await tick();
  const accept = vi.fn(loader.accept);
  const flow = createReplyFlow(
    {
      interpretReply: vi.fn(async () => ({
        kind: 'direction',
        interpretationId: 'i',
        understood: '直す',
      })),
      sendTypedReply: vi.fn(async () => ({})),
      cancelTypedReply: vi.fn(async () => {}),
      askTwin: vi.fn(),
    } as never,
    { isShown: () => true, later() {}, reload() {}, answered: vi.fn() },
  );
  const deps = {
    unchecked: new Map<string, number>(),
    detailOf: loader.detailOf,
    headlineOf: () => undefined,
    reasonOf: () => 'merge',
    open() {},
    leaveOut: vi.fn(),
    redraw() {},
    answered: vi.fn(),
    reread: (x: { id: string }) => api.getTicket(x.id),
    errorOf: () => undefined,
    actions: createTicketActions({
      tidied: () => {},
      closed: vi.fn(),
      redrawList() {},
      paneOf: () => undefined,
      refresh: async () => loader.loadDetails(),
      setKind: vi.fn(),
    }),
    refresh: vi.fn(() => loader.loadDetails()),
    accept,
    flow,
    openReview() {},
  } as never as cv.ConsultDeps;
  const c = (subset = tickets) =>
    ({
      id: t.id,
      tickets: subset,
      group: 'merge',
      closed: closedPrOf('merge', loader.detailOf(t)) !== undefined,
      why: '',
      deferred: false,
    }) as never;
  const focus = vi.fn();
  const prefill = vi.fn();
  const view = (tidy = true, subset = tickets) =>
    cv.consultationView(c(subset), deps, {
      tidy,
      place: 'home',
      box: { prefill, focus },
    }) as never as N;
  return { c, focus, prefill, tickets, deps, accept, view, flow, loader, t };
};
const btn = (v: N, s: string) =>
  v.all((n) => n.tag === 'button' && n.textContent.includes(s))[0]!;

it.each([
  ['open', '#15 にも答える', 'マージする', 'answerTicket'],
  ['closed', '#15 も片付ける', '完了にして', 'closeTicket'],
])(
  '%s のまとめから外した課題は操作せず、単独の相談に戻す',
  async (state, label, action, method) => {
    const h = await setup(() => state, [13, 15]);
    const box = h.view().all((n) => n.attrs['aria-label'] === label)[0]!;
    box.ls.change!({ target: { checked: false } });
    const send = btn(h.view(), action);
    expect(send.textContent).toContain('（1 件）');
    send.click();
    await tick();
    expect(api[method].mock.calls.map(([id]: [string]) => id)).toEqual([
      'me/app#13',
    ]);
    expect(h.deps.leaveOut).toHaveBeenCalledWith([tk(15)]);
  },
);

it.each([
  { place: 'ホーム', tidy: true, state: 'closed' },
  { place: '右の面', tidy: false, state: 'closed' },
])(
  '$place のボタンを押す直前に PR が $state になったら、送らずに片付けを出す',
  async ({ tidy, state }) => {
    let st = 'open';
    const h = await setup(() => st);
    const merge = btn(h.view(tidy), 'マージする');
    st = state;
    merge.click();
    await tick();
    expect(api.answerTicket).not.toHaveBeenCalled();
    expect(h.deps.answered).not.toHaveBeenCalled();
    expect(api.getTicket).toHaveBeenCalledTimes(2);
    expect(h.accept).toHaveBeenCalledWith(
      expect.objectContaining({ ticket: h.t }),
    );
    expect(cv.reportNotice(() => {}, h.t.id)?.textContent).toContain(
      CLOSED_PR_LINE,
    );
    const next = h.view(tidy);
    expect(btn(next, 'マージする')).toBeUndefined();
    btn(next, '完了にして').click();
    await tick();
    expect(api.closeTicket).toHaveBeenCalledOnce();
    expect(api.answerTicket).not.toHaveBeenCalled();
  },
);

it('まとめてマージでは閉じた PR だけを残し、マージ済みと開いた PR は core に渡す', async () => {
  const states = new Map<string, string>();
  const h = await setup((id) => states.get(id) ?? 'open', [13, 15, 16]);
  states.set('me/app#13', 'closed');
  states.set('me/app#15', 'merged');
  btn(h.view(), 'マージする').click();
  await tick();
  expect(api.answerTicket.mock.calls.map(([id]: [string]) => id)).toEqual([
    'me/app#15',
    'me/app#16',
  ]);
  expect(h.accept.mock.calls.map(([d]) => d.ticket.id)).toEqual(['me/app#13']);
  expect(h.deps.answered).toHaveBeenCalledWith('me/app#16@5');
});

it('マージ済みは片付けで閉じず、マージの返答を core に渡す', async () => {
  const h = await setup(() => 'merged');
  btn(h.view(), 'マージする').click();
  await tick();
  expect(api.answerTicket).toHaveBeenCalledWith(
    h.t.id,
    '1. マージする',
    5,
    undefined,
  );
  expect(api.closeTicket).not.toHaveBeenCalled();
});

it.each([
  ['open', 'マージする'],
  ['closed', '完了にして'],
] as const)(
  '%s の PR が読めなければ表示を保ち、再試行できる',
  async (state, label) => {
    const h = await setup(() => state);
    api.getTicket.mockResolvedValueOnce({
      ticket: h.t,
      comments: [esc],
      pullRequests: [],
      pullRequestErrors: ['timeout'],
    });
    btn(h.view(), label).click();
    await tick();
    expect(h.accept).not.toHaveBeenCalled();
    expect(api.answerTicket).not.toHaveBeenCalled();
    expect(api.closeTicket).not.toHaveBeenCalled();
    expect(cv.reportNotice(() => {}, h.t.id)?.textContent).toContain(
      'PR を読めなかった',
    );
    expect(h.loader.detailOf(h.t)?.pullRequests[0]?.number).toBe(14);
    btn(h.view(), label).click();
    await tick();
    expect(
      state === 'open' ? api.answerTicket : api.closeTicket,
    ).toHaveBeenCalledOnce();
  },
);

it.each([
  ['open', 'マージする'],
  ['closed', '完了にして'],
] as const)(
  '別のリポジトリが読めないだけなら、%s の PR への答えは送る',
  async (state, label) => {
    const h = await setup(() => state);
    const fresh = await api.getTicket(h.t.id);
    api.getTicket.mockResolvedValueOnce({
      ...fresh,
      pullRequestErrors: ['me/other: HTTP 404'],
    });
    btn(h.view(), label).click();
    await tick();
    expect(
      state === 'open' ? api.answerTicket : api.closeTicket,
    ).toHaveBeenCalledOnce();
  },
);
const boxes = (v: N) => v.all((n) => n.attrs.type === 'checkbox');
const exclude = (v: N) =>
  boxes(v)[1]!.ls.change!({ target: { checked: false } });
const update = async (h: Awaited<ReturnType<typeof setup>>, index: number) => {
  const ticket = h.tickets[index]!;
  api.getTicket.mockResolvedValueOnce({
    ticket,
    comments: [{ ...(esc as object), id: 99 }],
    pullRequests: [pr(14, 'closed')],
  });
  h.loader.forget(ticket);
  h.loader.loadDetails();
  await tick();
};

it('単独では片付けられ、戻って別の確認が変わっても外した課題は片付けない', async () => {
  const h = await setup(() => 'closed', [13, 15, 16]);
  exclude(h.view());
  expect(
    btn(h.view(true, [h.tickets[1]!]), '完了にして').attrs.disabled,
  ).toBeUndefined();
  expect(boxes(h.view())[1]!.attrs.checked).toBeUndefined();
  await update(h, 0);
  const v = h.view();
  expect(boxes(v)[1]!.attrs.checked).toBeUndefined();
  const confirm = vi.spyOn(window, 'confirm').mockImplementation(() => {
    h.view(true, [...h.tickets, tk(17)]);
    return true;
  });
  btn(v, '完了にして閉じる（2 件）').click();
  await tick();
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('2 件'));
  expect(api.closeTicket.mock.calls.map(([id]: [string]) => id)).toEqual([
    'me/app#13',
    'me/app#16',
  ]);
});

it('残りを片付けたあとに別の相談とまとまり直しても、外した課題は片付けない', async () => {
  const h = await setup(() => 'closed', [13, 15, 16]);
  exclude(h.view());
  api.closeTicket.mockImplementation(async (id: string) => {
    if (id === 'me/app#16') throw new Error('offline');
    return {};
  });
  btn(h.view(), '完了にして閉じる（2 件）').click();
  await tick();
  api.closeTicket.mockReset().mockResolvedValue({});
  const again = h.view(true, [h.tickets[2]!, h.tickets[1]!]);
  expect(boxes(again)[1]!.attrs.checked).toBeUndefined();
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  btn(again, '完了にして閉じる（1 件）').click();
  await tick();
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/対象: app#16$/));
  expect(api.closeTicket.mock.calls.map(([id]: [string]) => id)).toEqual([
    'me/app#16',
  ]);
});

it('自身の確認が新しくなったときと明示的に分けたときはチェックが戻る', async () => {
  const h = await setup(() => 'closed', [13, 15]);
  exclude(h.view());
  await update(h, 1);
  expect(boxes(h.view())[1]!.attrs.checked).toBeDefined();
  exclude(h.view());
  btn(h.view(), '1 件ずつ答える').click();
  expect(boxes(h.view())[1]!.attrs.checked).toBeDefined();
});

it('外した課題にも読み直し中に加わった課題にも返答しない', async () => {
  const h = await setup(() => 'open', [13, 15]);
  exclude(h.view());
  btn(h.view(), 'マージする（1 件）').click();
  h.view(true, [...h.tickets, tk(17)]);
  await tick();
  expect(api.answerTicket.mock.calls.map(([id]: [string]) => id)).toEqual([
    'me/app#13',
  ]);
});

it('再オープンで片付けを断ったら、読み直しの記憶を捨てて、次は開いた PR のマージ確認として出る', async () => {
  let st = 'closed';
  const h = await setup(() => st);
  st = 'open';
  btn(h.view(), '完了にして').click();
  await tick();
  await tick();
  await tick();
  expect(api.closeTicket).not.toHaveBeenCalled();
  expect(h.accept).toHaveBeenCalledWith(
    expect.objectContaining({ ticket: h.t }),
  );
  expect(
    h.view().all((n) => n.className === 'cv-title')[0]!.textContent,
  ).not.toContain('閉じられています');
});

it.each([{ ids: [13] }, { ids: [13, 15] }])(
  '印だけ外せなかったら片付け済みに注意を添え、残りも閉じる $ids',
  async ({ ids }) => {
    const h = await setup(() => 'closed', ids);
    api.closeTicket.mockResolvedValueOnce({
      ...h.t,
      state: 'closed',
      labelError: '閉じました。返答待ちの印は外せませんでした',
    });
    btn(h.view(), '完了にして').click();
    await tick();
    expect(h.deps.refresh).toHaveBeenCalledWith(
      new Set(ids.map((n) => 'me/app#' + n)),
    );
    expect(api.closeTicket.mock.calls.map(([id]: [string]) => id)).toEqual(
      ids.map((n) => 'me/app#' + n),
    );
    const text = cv.reportNotice(() => {})?.textContent;
    expect(text).toContain('片付けた: ' + ids.map((n) => '#' + n).join('、'));
    expect(text).toContain('注意: #13');
    expect(text).toContain('返答待ちの印は外せませんでした');
    expect(text).not.toContain('片付けられなかった');
  },
);

it('片付け中は「片付けています」と表示し、別の相談の行からも送れない', async () => {
  let st = 'closed';
  const h = await setup(() => st);
  const close = Promise.withResolvers<void>();
  api.closeTicket.mockImplementation(() => close.promise);
  btn(h.view(), '完了にして').click();
  await tick();
  const other = await setup(() => 'open');
  const submit = vi.spyOn(other.flow, 'submit');
  const row = btn(other.view(), 'マージしないで終える');
  row.click();
  expect(submit).not.toHaveBeenCalled();
  expect(cv.applyingView()?.textContent).toContain('片付けています');
  expect(cv.applyingView()?.textContent).not.toContain('答え');
  st = 'open';
  close.resolve();
  await tick();
  expect(row.attrs['aria-disabled']).toBe('true');
});

it('返答を数えているあいだは、控えめな片付けも押せない', async () => {
  const h = await setup(() => 'open');
  const t = h.t;
  const target = cv.replyTarget(
    {
      id: 'x',
      tickets: [t],
      group: 'merge',
      closed: false,
      why: '',
      deferred: false,
    } as never,
    h.deps,
  )!;
  await h.flow.submit('2. 直して', target, { place: 'home' });
  expect(h.flow.state().phase.kind).toBe('countdown');
  const v = h.view();
  expect('disabled' in btn(v, 'やらないで').attrs).toBe(true);
  const pick = btn(v, 'マージしないで終える');
  expect(pick.attrs['aria-disabled']).toBe('true');
  expect(pick.attrs).not.toHaveProperty('disabled');
});

it('単独なら説明も押せ、書く行は入力へ、確定の行は押せない', async () => {
  const { view, flow, prefill, focus } = await setup(() => 'open');
  const submit = vi.spyOn(flow, 'submit');
  const rows = () =>
    view()
      .all((n) => n.className === 'cv-option')
      .flatMap((row) => row.all((n) => n.tag === 'button'));
  expect(rows()).toHaveLength(2);
  expect(rows()[0]!.textContent).toContain('選ぶと: そのまま');
  expect(rows()[0]!.attrs['data-focus']).toBeTruthy();
  rows()[1]!.click();
  expect(prefill).toHaveBeenCalledWith('3. ');
  expect(submit).not.toHaveBeenCalled();
  rows()[0]!.click();
  expect(focus).not.toHaveBeenCalled();
  expect(submit).toHaveBeenCalledWith(
    '2',
    expect.objectContaining({ ticketId: 'me/app#13' }),
    expect.objectContaining({ place: 'home' }),
  );
});

it('まとめと閉じた PR は行から答えられない', async () => {
  for (const [state, ids] of [
    ['open', [13, 15]],
    ['closed', [13]],
  ] as const) {
    const h = await setup(() => state, [...ids]);
    expect(h.view().all((n) => n.className === 'cv-pick')).toHaveLength(0);
  }
});

it('声の入力中は行を押せず、確定が必要になった行は文に戻る', async () => {
  const { flow, view } = await setup(() => 'open');
  const source = { check() {} };
  const picks = () => view().all((n) => n.className === 'cv-pick');
  const submit = vi.spyOn(flow, 'submit');
  const old = picks()[0]!;
  flow.setDictating(source, true);
  old.click();
  expect(flow.state().entries.at(-1)).toMatchObject({
    message: { text: '声の入力が終わるまで、送れません' },
  });
  expect(submit).not.toHaveBeenCalled();
  flow.setDictating(source, false);
  vi.spyOn(flow, 'forced').mockReturnValue({
    all: false,
    options: new Set([2]),
  });
  expect(picks()).toHaveLength(1);
  expect(btn(view(), 'マージしないで終える').className).toBe('cv-confirm');
});

it('200 文字を超える行も全文を渡して選べる', async () => {
  const h = await setup(() => 'open');
  const text = '長い選択肢'.repeat(50);
  h.deps.detailOf(h.t)!.parsed.options[1]!.text = text;
  h.deps.reasonOf = () => 'agent';
  const submit = vi.spyOn(h.flow, 'submit');
  btn(h.view(), text).click();
  expect(submit).toHaveBeenCalledWith(
    '2',
    expect.anything(),
    expect.objectContaining({ option: expect.objectContaining({ text }) }),
  );
});

it('文字をドラッグして選択したクリックでは送らない', async () => {
  const { flow, view } = await setup(() => 'open');
  const submit = vi.spyOn(flow, 'submit');
  const row = btn(view(), 'マージしないで終える');
  Object.assign(window, {
    getSelection: () => ({
      isCollapsed: false,
      containsNode: (n: N) => n === row,
    }),
  });
  row.ls.click!({ detail: 1, currentTarget: row });
  expect(submit).not.toHaveBeenCalled();
});
it('桁数が番号だけの形式に収まらない行は押せない', async () => {
  const h = await setup(() => 'open');
  h.deps.detailOf(h.t)!.parsed.options[1]!.number = 1000;
  expect(btn(h.view(), 'マージしないで終える')).toBeUndefined();
});
it('同じコメントの本文変更を面に反映し、同じ選択肢にだけフォーカスを戻す', async () => {
  const h = await setup(() => 'open');
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  const pane = (text: string, previousConsult?: PaneConsult) =>
    ticketPane({
      detail: {
        ticket: h.t,
        comments: [{ ...(esc as object), body: text }],
        pullRequests: [],
        pullRequestErrors: [],
      },
      state: 'waiting',
      events: () => [],
      runNote: () => '',
      failed: () => false,
      openState: new Map(),
      answered: () => false,
      consult: h.deps,
      conversation: { flow: h.flow },
      previousConsult,
    } as unknown as PaneArgs).consult!;
  const first = pane(body);
  const second = pane(body.replace('そのまま', '変更後'), first);
  expect(second.node.textContent).toContain('変更後');
  const rows = (c: PaneConsult) =>
    (c.node as unknown as N).all((n) => n.className === 'cv-pick');
  const [changed, same] = rows(second);
  const focus = vi.fn();
  Object.assign(same!, { focus });
  Object.assign(changed!, { focus });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  const root = {
    querySelector: (s: string) =>
      rows(second).find(
        (n) => s === '[data-key="' + n.attrs['data-key'] + '"]',
      ),
  };
  const restore = (row: N) =>
    restoreFocus(
      root as unknown as HTMLElement,
      { dataset: { key: row.attrs['data-key'] } } as HTMLElement,
    );
  restore(rows(first)[0]!);
  expect(focus).not.toHaveBeenCalled();
  restore(rows(first)[1]!);
  expect(focus).toHaveBeenCalledTimes(1);
  second.box.dispose();
});

it('行で Enter を押し続けても、繰り返しの分では選び直さない', async () => {
  const { view } = await setup(() => 'open');
  const row = btn(view(), 'マージしないで終える');
  const press = (key: string, repeat: boolean) => {
    const preventDefault = vi.fn();
    row.ls.keydown!({ key, repeat, preventDefault });
    return preventDefault.mock.calls.length;
  };
  expect(press('Enter', false)).toBe(0);
  expect(press('Enter', true)).toBe(1);
});

async function homeConsult(state = 'open', ids = [13]) {
  const { c, deps, flow, tickets, loader, view } = await setup(
    () => state,
    ids,
  );
  vi.stubGlobal('localStorage', { getItem: () => null });
  const home = mountHome(flow, {
    flow,
    tickets: () => tickets,
    open: deps.open,
    redraw: vi.fn(),
  });
  const root = home.root as unknown as N;
  const render = (change = {}, over = {}) => {
    home.render({
      tickets,
      runState: { active: [], last: {} },
      liveLine: () => '',
      open: deps.open,
      stop: vi.fn(),
      resume: vi.fn(),
      answeredStopped: [],
      counts: { owner: 1, active: 0, doneToday: 0 },
      briefing: undefined,
      showOwnerTurn: vi.fn(),
      queue: [{ ...structuredClone(c()), ...change }],
      consult: deps,
      defer: vi.fn(),
      ...over,
    });
    return root.all((n) => n.className.startsWith('cv '))[0];
  };
  deps.redraw = () => render();
  return {
    render,
    root,
    loader,
    deps,
    view,
    tickets,
    target: () => cv.replyTarget(c(), deps),
  };
}

it('一覧に無い実行も ID で止められ、最初の一覧を読むまでは出さない', async () => {
  const { render, root } = await homeConsult();
  const stop = vi.fn();
  const over = {
    stop,
    runState: {
      active: [
        { ticket: 'other/lib#7', phase: 'running' },
        { ticket: 'other/lib#8', phase: 'queued' },
      ],
      last: {},
    },
    counts: { owner: 0, active: 2, doneToday: 0 },
  };
  render({}, over);
  expect(root.textContent).not.toContain('other/lib');
  expect(root.textContent).not.toContain('動いている');
  render({}, { ...over, briefing: [] });
  expect(root.textContent).toContain('動いている 2 件');
  expect(root.textContent).toContain('other/lib#7');
  btn(root, '止める').click();
  btn(root, '順番から外す').click();
  expect(stop.mock.calls).toEqual([['other/lib#7'], ['other/lib#8']]);
});

it('同じ相談でも、先に聞く理由が変わったら出し直す', async () => {
  const { render } = await homeConsult();
  render({ why: '古い理由' });
  expect(render({ why: '新しい理由' })!.textContent).toContain('新しい理由');
});

it('ホームで同じ相談を読み直しても相談の要素を残す', async () => {
  const { render } = await homeConsult();
  const first = render()!;
  const button = btn(first, 'マージする');
  const focus = button.dataset.focus;
  expect(focus).toBeTruthy();
  expect(render()).toBe(first);
  expect(first.removed).toBe(0);
  expect(button.dataset.focus).toBe(focus);
});

it('同じ文の別の確認に替わったら、新しい確認にだけ返答する', async () => {
  const { render, loader, deps } = await homeConsult();
  const first = render()!;
  const next = await api.getTicket('me/app#13');
  next.comments = [{ ...next.comments[0], id: 6 }];
  loader.accept(next);
  const submit = vi.spyOn(deps.flow, 'submit');
  const changed = render()!;
  expect(changed.textContent).toBe(first.textContent);
  btn(changed, 'マージしないで終える').click();
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    '2',
    expect.objectContaining({ consultationId: 6 }),
    expect.objectContaining({ place: 'home' }),
  );
});

it('文が同じでも PR の先頭が変われば新しい PR を開く', async () => {
  const { render, loader, deps } = await homeConsult();
  deps.openReview = vi.fn();
  const first = render()!;
  const next = await api.getTicket('me/app#13');
  next.pullRequests[0].head = 'new';
  loader.accept(next);
  const changed = render()!;
  expect(changed.textContent).toBe(first.textContent);
  expect(changed).not.toBe(first);
  btn(changed, 'PR #14').click();
  expect(deps.openReview).toHaveBeenCalledWith(
    expect.objectContaining({ pullRequests: next.pullRequests }),
  );
});

it('送信中は相談を外し、失敗時は結果と再試行できる相談を出す', async () => {
  const { render, root, deps } = await homeConsult();
  const first = render()!;
  api.answerTicket.mockRejectedValueOnce(new Error('送信失敗'));
  btn(first, 'マージする').click();
  expect(render()).toBeUndefined();
  await tick();
  const retry = render()!;
  expect(root.textContent).toContain('送信失敗');
  expect(retry).not.toBe(first);
  btn(retry, 'マージする').click();
  await tick();
  expect(deps.answered).toHaveBeenCalledTimes(1);
  expect(root.textContent).not.toContain('送信失敗');
});

it.each(['open', 'closed'])(
  '%s の相談では PR の時刻だけが進む',
  async (state) => {
    const { render, loader } = await homeConsult(state);
    const next = await api.getTicket('me/app#13');
    next.pullRequests[0].updatedAt = new Date().toISOString();
    loader.accept(next);
    const first = render()!;
    const time = first.all(
      (n) => n.tag === '#' && n.textContent.includes('たった今'),
    )[0]!;
    const write = vi.spyOn(time, 'textContent', 'set');
    render();
    expect(write).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 5 * 60 * 60_000);
    expect(render()).toBe(first);
    expect(first.textContent).toContain('5 時間前');
    expect(write).toHaveBeenCalledExactlyOnceWith('5 時間前');
    expect(first.removed).toBe(0);
  },
);

it('読み取りから送信が終わるまで確定ボタンを無効にする', async () => {
  const { render, deps, target } = await homeConsult();
  const disabled = () => 'disabled' in btn(render()!, 'マージする').attrs;
  expect(disabled()).toBe(false);
  const sending = deps.flow.submit('進める', target(), { place: 'home' });
  expect(disabled()).toBe(true);
  await sending;
  vi.advanceTimersByTime(5000);
  expect(deps.flow.state().phase).toMatchObject({ what: 'sending' });
  expect(disabled()).toBe(true);
  await tick();
  expect(disabled()).toBe(false);
});

it('まとめのチェックを外すと答える件数が減る', async () => {
  const { render } = await homeConsult('open', [13, 15]);
  const first = render()!;
  expect(btn(first, 'マージする').textContent).toContain('2 件');
  boxes(first)[1]!.ls.change!({ target: { checked: false } });
  expect(btn(render()!, 'マージする').textContent).toContain('1 件');
});

it('片付け中は押せず、失敗すると理由を出して操作を戻す', async () => {
  const { render, root } = await homeConsult();
  api.closeTicket.mockRejectedValueOnce(new Error('片付け失敗'));
  btn(render()!, '完了にして閉じる').click();
  expect(btn(render()!, 'やらないで閉じる').attrs).toHaveProperty('disabled');
  await tick();
  expect(btn(render()!, '完了にして閉じる').attrs).not.toHaveProperty(
    'disabled',
  );
  expect(root.textContent).toContain('片付け失敗');
});

it('チケットの面から戻ったあと、PR 作成の失敗はホームに出る', async () => {
  const { render, loader, view } = await homeConsult();
  const next = await api.getTicket('me/app#13');
  loader.accept({ ...next, pullRequests: [], canOpenPullRequest: 'answer' });
  api.openPullRequestAndContinue = vi
    .fn()
    .mockRejectedValue(new Error('PR 作成失敗'));
  render();
  window.dispatchEvent(
    new CustomEvent('twin:view', { detail: { view: 'tickets' } }),
  );
  const pane = view(false);
  window.dispatchEvent(
    new CustomEvent('twin:view', { detail: { view: 'home' } }),
  );
  const home = render()!;
  btn(home, 'PR を作って続ける').click();
  await tick();
  expect(home.textContent).toContain('PR 作成失敗');
  expect(pane.textContent).not.toContain('PR 作成失敗');
});

it.each(['見出し', '読込失敗'])(
  '未読の相談の%sが変わると表示に反映する',
  async (change) => {
    const { render, deps } = await homeConsult();
    deps.detailOf = () => undefined;
    const first = render()!;
    if (change === '見出し') deps.headlineOf = () => '次の相談';
    else deps.errorOf = () => '失敗';
    const text =
      change === '見出し' ? '次の相談' : '相談の中身を読めませんでした';
    expect(first.textContent).not.toContain(text);
    expect(render()!.textContent).toContain(text);
  },
);

it.each(['理由', '個別の確定', '全件の確定'])(
  '%sが変わって文で答えられなくなると確定ボタンに変わる',
  async (change) => {
    const { render, deps } = await homeConsult();
    const option = () => btn(render()!, 'マージしないで終える').className;
    expect(option()).toBe('cv-pick');
    if (change === '理由') deps.reasonOf = () => undefined;
    else
      vi.spyOn(deps.flow, 'forced').mockReturnValue({
        all: change === '全件の確定',
        options: new Set(change === '個別の確定' ? [2] : []),
      });
    expect(option()).toBe('cv-confirm');
  },
);

it('種類の名前を変えると相談の表示も変わる', async () => {
  const { render, tickets } = await homeConsult();
  Object.assign(tickets[0]!, { kind: 'feature' });
  expect(render()!.textContent).toContain('機能');
  const renamed = kinds
    .currentKinds()
    .map((k) => ({ ...k, name: '新しい種類' }));
  const spy = vi.spyOn(kinds, 'currentKinds').mockReturnValue(renamed);
  try {
    expect(render()!.textContent).toContain('新しい種類');
  } finally {
    spy.mockRestore();
  }
});
