import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseUnifiedDiff } from '../src/core/diff-parse';
import type { TicketDiffResult } from '../src/shared/ticket-diff';
import type { PullRequest, TicketDetail } from '../src/shared/types';
import type { ReplyInterpretation } from '../src/shared/reply';
import { createReplyFlow, type ReplyTarget } from '../src/renderer/reply-flow';
import {
  createReviewHost,
  type ReviewHostDeps,
} from '../src/renderer/review-host';
import {
  composeFixReply,
  type ReviewComment,
} from '../src/renderer/review-send';
import { loadPending, savePending } from '../src/renderer/review-store';
import {
  createReviewView,
  type ReviewView,
  type ReviewDeps,
} from '../src/renderer/review-view';

const FIX_OPTIONS = [
  {
    number: 2,
    text: '直してほしい点を書く',
    consequence: '',
    needsInput: true,
  },
];

const ID = 'me/app#1';
const KEY = 'me/app#1@10';
const target: ReplyTarget = {
  key: KEY,
  ticketId: ID,
  consultationId: 10,
  bundle: false,
  title: 't',
  mark: 'gate',
};

const comment = (
  id: string,
  over: Partial<ReviewComment> = {},
): ReviewComment => ({
  id,
  text: `指摘 ${id}`,
  head: 'h1',
  ...over,
});

const memory = () => {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
};

const pr = {
  repo: 'me/app',
  number: 11,
  title: '表示中',
  head: 'h1',
  state: 'open',
} as PullRequest;
const detail = {
  ticket: { id: ID, repo: 'me/app', state: 'open', needsHuman: true },
  comments: [{ id: 10, marker: { kind: 'escalation' } }],
  pullRequests: [pr],
  pullRequestErrors: [],
} as TicketDetail;
const diff = { ok: true, diff: { head: 'h1' } } as TicketDiffResult;

function setup(over: Partial<ReviewHostDeps> = {}) {
  const store = memory();
  const detailRoot = { append: vi.fn() };
  const listRoot = { hidden: false };
  const flow = {
    subscribe: () => () => {},
    state: () => ({ phase: { kind: 'idle' }, entries: [] }),
    anchor: () => 0,
    submit: vi.fn(),
    leave: vi.fn(),
    draft: vi.fn(() => ''),
    setDraft: vi.fn(),
  };
  const views: ReviewView[] = [];
  const screens: ReviewDeps[] = [];
  const createView = vi.fn((props: ReviewDeps): ReviewView => {
    screens.push(props);
    let comments: readonly ReviewComment[] = loadPending(store, ID);
    const view: ReviewView = {
      root: { remove: vi.fn() } as unknown as HTMLElement,
      input: { id: 'input' } as unknown as HTMLElement,
      reload: vi.fn(async () => {
        await props.load();
      }),
      refresh: vi.fn(),
      comments: () => comments,
      removeSent: vi.fn((ids) => {
        comments = comments.filter((c) => !ids.includes(c.id));
      }),
      dispose: vi.fn(),
    };
    views.push(view);
    return view;
  });
  let selected: string | undefined = ID;
  let consult: { optionNumber: number | undefined } | undefined = {
    optionNumber: 2,
  };
  let visible = true;
  const deps: ReviewHostDeps = {
    detailRoot: detailRoot as unknown as HTMLElement,
    listRoot: listRoot as unknown as HTMLElement,
    tickets: () => [detail.ticket],
    selected: () => selected,
    consultFor: () =>
      consult && { target, isMerge: true, optionNumber: consult.optionNumber },
    flow: flow as never,
    conversation: {} as never,
    store,
    getTicket: vi.fn(async () => detail),
    load: vi.fn(async () => diff),
    openGitHub: vi.fn(),
    createView,
    onScreen: vi.fn(() => visible),
    changed: vi.fn(),
    toConsult: vi.fn(),
    ...over,
  };
  const host = createReviewHost(deps);
  return {
    host,
    deps,
    flow,
    store,
    views,
    screens,
    listRoot,
    select: (id: string | undefined) => (selected = id),
    setConsult: (c: typeof consult) => (consult = c),
    setVisible: (v: boolean) => (visible = v),
  };
}

describe('画面を開く', () => {
  it('「戻る」のときだけ一覧を表示してから開いた操作に戻す', async () => {
    const t = setup();
    const onBack = vi.fn(() => expect(t.listRoot.hidden).toBe(false));
    await t.host.open(ID, detail, onBack);
    t.screens[0]!.toConsult();
    expect(onBack).not.toHaveBeenCalled();
    await t.host.open(ID, detail, onBack);
    t.screens[1]!.back();
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('開くと、ほかの場所で数えていた返答を取り消してから、画面を作り、一覧を隠す', async () => {
    const t = setup();
    await t.host.open(ID);
    expect(t.flow.leave).toHaveBeenCalled();
    expect(t.deps.createView).toHaveBeenCalledTimes(1);
    expect(t.listRoot.hidden).toBe(true);
    expect(t.host.isOpen()).toBe(true);
    expect(t.deps.changed).toHaveBeenCalled();
  });

  it('押した時点で面にあった題で開き、差分と相談の確認を並行する。確認前は渡せない', async () => {
    const read = Promise.withResolvers<TicketDetail>();
    const t = setup({ getTicket: vi.fn(() => read.promise) });
    const opened = t.host.open(ID, detail);
    const view = t.screens[0]!;
    expect(t.listRoot.hidden).toBe(true);
    expect(view.pr).toEqual(pr);
    expect(t.deps.load).toHaveBeenCalledWith(ID);
    expect(t.deps.getTicket).toHaveBeenCalledWith(ID);
    expect(view.consult()).toBeUndefined();
    expect(t.host.isShown(KEY)).toBe(false);
    await opened;
    expect(view.consult()).toBeUndefined();
    read.resolve({ ...detail, pullRequests: [{ ...pr, title: '新しい題' }] });
    await vi.waitFor(() => expect(view.pr?.title).toBe('新しい題'));
    expect(view.consult()?.target.key).toBe(KEY);
    expect(t.host.isShown(KEY)).toBe(true);
  });

  it.each([
    ['別の先頭', { ...detail, pullRequests: [{ ...pr, head: 'other' }] }],
    ['閉じた PR', { ...detail, pullRequests: [{ ...pr, state: 'closed' }] }],

    [
      '相談が指す先頭が違う',
      {
        ...detail,
        comments: [
          { id: 10, marker: { kind: 'escalation', attrs: { head: 'h0' } } },
        ],
      },
    ],
    ['相談が無くなった', { ...detail, comments: [] }],
    ['PR の一部だけ読めた', { ...detail, pullRequestErrors: ['失敗'] }],
  ] as const)('%s なら送らない', async (_, fresh) => {
    const t = setup({ getTicket: async () => fresh as TicketDetail });
    await t.host.open(ID, detail);
    expect(t.screens[0].consult()).toBeUndefined();
    expect(t.host.isShown(KEY)).toBe(false);
  });

  it('前の版の指摘を残したまま、行番号に印を付けて渡せる', async () => {
    const t = setup();
    savePending(t.store, ID, [
      comment('old', { head: 'h0', path: 'a.ts', line: 10 }),
    ]);
    await t.host.open(ID, detail);
    expect(t.screens[0].consult()?.target.key).toBe(KEY);
    expect(composeFixReply(2, t.views[0].comments(), 'h1')).toContain(
      'a.ts:10（前の版の行番号）',
    );
  });

  it.each(['h1', 'h2'])(
    '別の PR に替わったら同じ repo を優先し、新しい先頭 %s で確かめる',
    async (head) => {
      const next = { ...pr, number: 12, head };
      const t = setup({
        getTicket: async () => ({
          ...detail,
          pullRequests: [{ ...pr, repo: 'me/lib' }, next],
        }),
      });
      await t.host.open(ID, detail);
      expect(t.screens[0].pr).toEqual(next);
      expect(t.screens[0].notice).toContain('PR #12');
      expect(Boolean(t.screens[0].consult())).toBe(head === 'h1');
    },
  );

  it('差分に失敗したら送らず、読み直して一致したら渡せる', async () => {
    const t = setup({
      load: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, error: { kind: 'no_worktree' } })
        .mockResolvedValue(diff),
    });
    await t.host.open(ID, detail);
    expect(t.screens[0].consult()).toBeUndefined();
    await t.views[0].reload(false);
    expect(t.screens[0].consult()?.target.key).toBe(KEY);
  });

  it('閉じて同じチケットを開き直しても、最初の応答で置き換えない', async () => {
    const read = Promise.withResolvers<TicketDetail>();
    const t = setup({
      getTicket: vi
        .fn()
        .mockReturnValueOnce(read.promise)
        .mockResolvedValue(detail),
    });
    await t.host.open(ID);
    t.host.close();
    await t.host.open(ID);
    read.resolve({ ...detail, pullRequests: [{ ...pr, title: '古い題' }] });
    await read.promise;
    expect(t.screens[1].pr).toEqual(pr);
    expect(t.screens[0].pr).toBeUndefined();
  });

  it('別のチケットに選び直した後の応答を捨てる', async () => {
    const read = Promise.withResolvers<TicketDetail>();
    const t = setup({ getTicket: () => read.promise });
    await t.host.open(ID);
    t.select('me/app#2');
    read.resolve(detail);
    await read.promise;
    expect(t.screens[0].pr).toBeUndefined();
    expect(t.screens[0].consult()).toBeUndefined();
  });

  it('PR が読めなくても、変更は見られるよう開く', async () => {
    const t = setup({
      getTicket: vi.fn(async () => {
        throw new Error('GitHub に届きません');
      }),
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await t.host.open(ID);
    expect(t.deps.createView).toHaveBeenCalledTimes(1);
    expect(t.screens[0].consult()).toBeUndefined();
  });
});

describe('閉じる', () => {
  it('閉じると、数えている返答を取り消し、画面を捨て、一覧を戻す', async () => {
    const t = setup();
    await t.host.open(ID);
    t.flow.leave.mockClear();
    t.host.close();
    expect(t.flow.leave).toHaveBeenCalledTimes(1);
    expect(t.views[0]!.dispose).toHaveBeenCalled();
    expect(t.views[0]!.root.remove).toHaveBeenCalled();
    expect(t.listRoot.hidden).toBe(false);
    expect(t.host.isOpen()).toBe(false);
  });

  it('開いていないときに閉じても、何も取り消さない', () => {
    const t = setup();
    t.host.close();
    expect(t.flow.leave).not.toHaveBeenCalled();
  });
});

describe('isShown: この画面の入力が見えているあいだだけ', () => {
  it('開いていて、その相談で、入力が画面の中にあるとき', async () => {
    const t = setup();
    expect(t.host.isShown(KEY)).toBe(false);
    await t.host.open(ID);
    expect(t.host.isShown(KEY)).toBe(true);
    expect(t.deps.onScreen).toHaveBeenLastCalledWith(t.views[0]!.input);
    expect(t.host.isShown('other')).toBe(false);
    t.setVisible(false);
    expect(t.host.isShown(KEY)).toBe(false);
    t.setVisible(true);
    t.setConsult(undefined);
    expect(t.host.isShown(KEY)).toBe(false);
  });

  it('閉じたら、同じ相談でも false', async () => {
    const t = setup();
    await t.host.open(ID);
    t.host.close();
    expect(t.host.isShown(KEY)).toBe(false);
  });
});

describe('answered: 渡した返答に入っていた指摘だけが、役目を終える', () => {
  const a = comment('a', { path: 'a.ts', line: 1 });
  const b = comment('b');

  it('画面が開いているとき: 渡した文に入っていた指摘だけを画面が外す。数えているあいだに足した指摘は残る', async () => {
    const t = setup();
    savePending(t.store, ID, [a]);
    await t.host.open(ID);
    const sent = composeFixReply(2, [a]);
    savePending(t.store, ID, [a, b]);
    t.views[0]!.removeSent = vi.fn();
    expect(t.host.answered(ID, KEY, sent)).toBe(true);
    expect(t.views[0]!.removeSent).toHaveBeenCalledWith(['a']);
  });

  it('画面を閉じたあとに渡し終えても、数えているあいだに足した指摘は消えない', async () => {
    const t = setup();
    savePending(t.store, ID, [a]);
    const sent = composeFixReply(2, [a]);
    savePending(t.store, ID, [a, b]);
    expect(t.host.answered(ID, KEY, sent)).toBe(true);
    expect(loadPending(t.store, ID).map((c) => c.id)).toEqual(['b']);
  });

  it('指摘を含まない返答（ほかの選択肢、質問への答え）では、指摘を消さず、何も外していないと返す', () => {
    const t = setup();
    savePending(t.store, ID, [a, b]);
    expect(t.host.answered(ID, KEY, '1')).toBe(false);
    expect(t.host.answered(ID, KEY, '3. 書き直して')).toBe(false);
    expect(loadPending(t.store, ID)).toHaveLength(2);
  });

  it('指摘を渡せる選択肢が無い相談への返答では、番号が同じ文でも、指摘は消さない', () => {
    const t = setup();
    t.setConsult({ optionNumber: undefined });
    savePending(t.store, ID, [a]);
    expect(t.host.answered(ID, KEY, composeFixReply(2, [a]))).toBe(false);
    expect(loadPending(t.store, ID)).toHaveLength(1);
  });

  it('返答を渡すと実行が始まり、相談が待っているものでなくなっても、見ていたあいだに控えた選択肢の番号で片付ける', async () => {
    const t = setup();
    savePending(t.store, ID, [a, b]);
    await t.host.open(ID);
    // 相談を見ているあいだ（数えているあいだの 1 秒ごとの確認、一覧の読み直し）に番号を控える
    expect(t.host.isShown(KEY)).toBe(true);
    // 実行が始まり、返事より先に実行の知らせが届いた
    t.setConsult(undefined);
    expect(t.host.answered(ID, KEY, composeFixReply(2, [a]))).toBe(true);
    expect(t.views[0]!.removeSent).toHaveBeenCalledWith(['a']);
  });

  it('相談の画面の外（ホームや面）で見た相談の番号も、surface のときに控える', () => {
    const t = setup();
    t.setConsult(undefined);
    savePending(t.store, ID, [a]);
    t.host.surface(ID, KEY, FIX_OPTIONS, 'merge');
    expect(t.host.answered(ID, KEY, composeFixReply(2, [a]))).toBe(true);
    expect(loadPending(t.store, ID)).toHaveLength(0);
  });

  it('控えていない相談では、片付けない（失うより、二重に渡すほうが安い）', () => {
    const t = setup();
    t.setConsult(undefined);
    savePending(t.store, ID, [a]);
    expect(t.host.answered(ID, KEY, composeFixReply(2, [a]))).toBe(false);
    expect(loadPending(t.store, ID)).toHaveLength(1);
  });

  it('下書きに入れた指摘を、本人が足して送った場合も、入っていた指摘だけ外す', () => {
    const t = setup();
    savePending(t.store, ID, [a, b]);
    const sent = `${composeFixReply(2, [a])}\n\nあと、テストも`;
    expect(t.host.answered(ID, KEY, sent)).toBe(true);
    expect(loadPending(t.store, ID).map((c) => c.id)).toEqual(['b']);
  });
});

describe('surface: 渡せなかった指摘を、相談の返答の下書きに入れる', () => {
  const options = FIX_OPTIONS;
  it('相談を初めて見たときに 1 度だけ。見たときに指摘が無かった相談には、あとから足した指摘を入れない（画面で渡せる）', () => {
    const t = setup();
    expect(t.host.surface(ID, KEY, options, 'merge')).toBe(false);
    savePending(t.store, ID, [comment('a')]);
    expect(t.host.surface(ID, KEY, options, 'merge')).toBe(false);
    expect(t.flow.setDraft).not.toHaveBeenCalled();
  });

  it('相談ごとに 1 度。書きかけの下書きは上書きしない', () => {
    const t = setup();
    savePending(t.store, ID, [comment('a')]);
    expect(t.host.surface(ID, KEY, options, 'merge')).toBe(true);
    expect(t.flow.setDraft).toHaveBeenCalledWith(KEY, '2. 指摘 a');
    expect(t.host.surface(ID, KEY, options, 'merge')).toBe(false);
    const u = setup();
    u.flow.draft.mockReturnValue('書きかけ' as never);
    savePending(u.store, ID, [comment('a')]);
    expect(u.host.surface(ID, KEY, options, 'merge')).toBe(false);
    expect(u.flow.setDraft).not.toHaveBeenCalled();
  });
});

describe('PR と差分を読み直す順番（本物のレビュー画面）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  class Node {
    static active: Node | undefined;
    children: Node[] = [];
    scrollLeft = 0;
    dataset = {};
    style = {};
    className = '';
    textContent = '';
    value = '';
    disabled = false;
    click = (_target?: unknown) => {};
    role = '';
    setAttribute(name: string, value: string) {
      if (name === 'role') this.role = value;
      if (name === 'disabled') this.disabled = true;
    }
    input = () => {};
    submit = () => {};
    addEventListener(
      type: string,
      fn: (e: { target?: unknown; preventDefault: () => void }) => void,
    ) {
      if (type === 'click')
        this.click = (target) => fn({ target, preventDefault: vi.fn() });
      if (type === 'input') this.input = () => fn({ preventDefault: vi.fn() });
      if (type === 'submit')
        this.submit = () => fn({ preventDefault: vi.fn() });
    }
    append(...nodes: Node[]) {
      this.children.push(...nodes);
    }
    replaceChildren() {
      if (Node.active && this.all().includes(Node.active))
        Node.active = undefined;
      this.children = [];
    }
    focus() {
      Node.active = this;
    }
    all(): Node[] {
      return [this, ...this.children.flatMap((n) => n.all())];
    }
    querySelector(cls: string) {
      return this.all().find((n) =>
        n.className.split(' ').includes(cls.slice(1)),
      );
    }
  }
  function stubDom() {
    Node.active = undefined;
    vi.stubGlobal('window', { getSelection: () => null });
    vi.stubGlobal('document', {
      createElement: () => new Node(),
      createDocumentFragment: () => new Node(),
      querySelectorAll: () => [],
      createTextNode: (textContent: string) =>
        Object.assign(new Node(), { textContent }),
    });
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
  }

  function revision(head: string) {
    return {
      ok: true,
      diff: {
        head,
        files: [],
        groups: [{ title: '修正', summary: '説明', files: [] }],
      },
    } as TicketDiffResult;
  }

  async function editor(pending: ReviewComment[] = []) {
    stubDom();
    let view!: ReviewView;
    let head = 'h1';
    const files = parseUnifiedDiff(`diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -7,0 +8,2 @@
+first
+second
diff --git a/b.ts b/b.ts
--- a/b.ts
+++ b/b.ts
@@ -0,0 +1 @@
+other
`).files;
    const t = setup({
      load: async () => {
        const result = revision(head);
        if (result.ok) {
          result.diff.files = files;
          result.diff.groups = files.map((f) => ({
            title: f.path,
            summary: '説明',
            files: [f.path],
          }));
        }
        return result;
      },
      createView: (props) => (view = createReviewView(props)),
    });
    savePending(t.store, ID, pending);
    await t.host.open(ID, detail);
    const root = view.root as unknown as Node;
    const form = root.querySelector('.rv-form')!;
    const pick = (ln: string) =>
      root.querySelector('.rv-main')!.click({
        closest: () => ({
          dataset: { ln },
          closest: () => ({ dataset: { path: 'a.ts' } }),
        }),
      });
    return {
      view,
      root,
      form,
      pick,
      move: () =>
        root
          .all()
          .find((n) => n.className === 'rv-gi')!
          .click(),
      target: () => root.querySelector('.rv-target')!,
      update: async () => {
        head = 'h2';
        await view.reload(false);
      },
      send: t.flow.submit,
      store: t.store,
      input: form.querySelector('.chat-input')!,
      add: form.querySelector('.secondary')!,
      messages: () =>
        root
          .all()
          .filter((n) => ['status', 'alert'].includes(n.role))
          .map((n) => n.textContent)
          .join(' '),
    };
  }

  it('保存済みの49件に5000字を足せる。51件目は入力に残す', async () => {
    const { view, store, input, add, messages } = await editor(
      Array.from({ length: 49 }, (_, i) => comment(String(i))),
    );
    input.value = '  ' + '😀'.repeat(2500) + '　';
    add.click();
    expect(view.comments()).toHaveLength(50);
    expect(view.comments()[49].text).toBe('😀'.repeat(2500));
    expect(loadPending(store, ID)).toEqual(view.comments());
    input.value = 'もう一件';
    add.click();
    expect(input.value).toBe('もう一件');
    expect(messages()).toMatch(/50.*消/);
    expect(view.comments()).toHaveLength(50);
  });

  it('5001字なら行と全文を残し、既存の指摘も送らない', async () => {
    const { view, input, form, pick, add, messages, send } = await editor([
      comment('a'),
    ]);
    pick('8');
    const text = '😀'.repeat(2500) + 'あ';
    input.value = text;
    form.submit();
    expect(send).not.toHaveBeenCalled();
    expect(input.value.length).toBe(5001);
    expect(input.value).toBe(text);
    expect(messages()).toMatch(/5,?000.*短/);
    expect(view.comments()).toEqual([comment('a')]);
    input.value = '修正';
    add.click();
    expect(view.comments()[1]).toMatchObject({ line: 8, text: '修正' });
  });

  it('保存できなくても画面に残し、開き直すと失うことを知らせる', async () => {
    const { view, input, store, add, messages } = await editor();
    const failure = vi.spyOn(store, 'setItem').mockImplementation(() => {
      throw Error();
    });
    input.value = '残す';
    add.click();
    view.refresh();
    expect(view.comments()[0].text).toBe('残す');
    expect(messages()).toMatch(/保存.*開き直/);
    failure.mockRestore();
    input.value = '追加';
    add.click();
    expect(messages()).not.toContain('開き直');
  });

  it.each([false, true])(
    '移動しても書きかけの宛先を保つ（選び直し %s）',
    async (change) => {
      const { view, root, input, add, pick } = await editor();
      pick('8');
      input.value = '直す';
      root
        .all()
        .find((n) => n.className === 'rv-gi')!
        .click();
      if (change) pick('9');
      const line = change ? 9 : 8;
      expect(
        root
          .querySelector('.rv-target')!
          .all()
          .map((n) => n.textContent),
      ).toContain('a.ts:' + line);
      add.click();
      expect(view.comments()[0]).toMatchObject({
        path: 'a.ts',
        line,
        head: 'h1',
      });
    },
  );

  it.each([
    [true, 1, 'b.ts', 1],
    [false, 1, 'a.ts', 8],
    [true, 2, 'a.ts', 8],
  ] as const)(
    '移動 %s、文で b.ts の %i 行目を指定すると %s の %i 行目に付く',
    async (moved, n, path, line) => {
      const { pick, move, input, add, view, target } = await editor();
      pick('8');
      input.value = '書きかけ';
      if (moved) move();
      input.value = `b.ts の ${n} 行目、直す`;
      input.input();
      expect(
        target()
          .all()
          .map((n) => n.textContent),
      ).toContain(`${path}:${line}`);
      add.click();
      expect(view.comments()[0]).toMatchObject({ path, line });
    },
  );

  it.each([true, false])(
    '入力を空白にしたら別のまとまりの選択だけ外す（移動 %s）',
    async (moved) => {
      const { pick, move, input, add, view } = await editor();
      pick('8');
      input.value = '書きかけ';
      if (moved) move();
      input.value = ' 　';
      input.input();
      input.value = '別の話';
      add.click();
      expect(view.comments()[0].line).toBe(moved ? undefined : 8);
    },
  );

  it.each(['編集', '見た', '次', '送信'])(
    '%sで追加を断った理由だけ消す',
    async (action) => {
      const { input, add, store, messages, form, send } = await editor();
      store.setItem = () => {
        throw Error();
      };
      input.value = '未保存';
      add.click();
      input.value = 'あ'.repeat(5001);
      add.click();
      expect(messages()).toContain('短');
      input.value = action === '送信' ? '' : action;
      if (action === '編集') input.input();
      else form.submit();
      if (action === '送信') expect(send).toHaveBeenCalledOnce();
      expect(messages()).not.toContain('短');
      expect(messages()).toContain('開き直');
    },
  );

  it('「PR 全体への指摘にする」を選んだら、文で指した行にも付けない', async () => {
    const { pick, move, target, input, add, view } = await editor();
    pick('8');
    input.value = '書きかけ';
    move();
    input.value = 'b.ts の 1 行目、全体の話';
    input.input();
    target().querySelector('.secondary')!.click();
    input.value += 'です';
    input.input();
    add.click();
    expect(view.comments()[0].line).toBeUndefined();
    // 次の文には引き継がない
    input.value = 'b.ts の 1 行目、直す';
    add.click();
    expect(view.comments()[1]).toMatchObject({ path: 'b.ts', line: 1 });
  });

  it('先頭が変わったら、書きかけでも古い行に付けない', async () => {
    const { pick, input, add, view, update } = await editor();
    pick('8');
    input.value = '直す';
    await update();
    add.click();
    expect(view.comments()[0]).toMatchObject({ head: 'h2', text: '直す' });
    expect(view.comments()[0].line).toBeUndefined();
  });

  it('通知後も「PR 全体への指摘にする」にフォーカスが残る', async () => {
    const { pick, target, view } = await editor();
    pick('8');
    target().querySelector('.secondary')!.focus();
    view.refresh();
    expect(Node.active).toBe(target().querySelector('.secondary'));
  });

  it('先頭が変わると一覧の指摘に前の版の印が付く', async () => {
    const { root, update } = await editor([comment('a')]);
    const stale = () =>
      root.querySelector('.rv-pending')!.querySelector('.rv-stale');
    expect(stale()).toBeUndefined();
    await update();
    expect(
      stale()
        ?.all()
        .map((n) => n.textContent),
    ).toContain('前の版に付けた指摘');
  });

  it.each(['次', '追加'])(
    '%sの後は次の指摘に選択を引き継がない',
    async (action) => {
      const { pick, input, add, view, target } = await editor();
      pick('8');
      input.value = action;
      add.click();
      expect(target().querySelector('.rv-hint')).toBeDefined();
      input.value = '別の話';
      add.click();
      expect(view.comments().at(-1)?.line).toBeUndefined();
    },
  );

  it('更新後も同じ指摘の消すに留まり、削除後は次の消すに移らない', async () => {
    const { view, root } = await editor([comment('a'), comment('b')]);
    const remove = () =>
      root.querySelector('.rv-pending')!.querySelector('.link')!;
    remove().focus();
    view.refresh();
    expect(Node.active === remove()).toBe(true);
    remove().click();
    expect(view.comments()).toEqual([comment('b')]);
    expect(Node.active).not.toBe(remove());
  });
  it.each(['数えている', '送っている'])(
    '%s間は指摘を消せず、同じ文を足しても入力に残る',
    async (stage) => {
      stubDom();
      vi.useFakeTimers();
      const sent = Promise.withResolvers<void>();
      const flow = createReplyFlow(
        {
          interpretReply: async () => ({
            kind: 'answer',
            interpretationId: 'reply',
            option: 2,
            optionLabel: '直してほしい点を書く',
            understood: '指摘',
          }),
          sendTypedReply: () => sent.promise,
          cancelTypedReply: vi.fn(),
          askTwin: vi.fn(),
        },
        {
          isShown: (key) => t.host.isShown(key),
          later: vi.fn(),
          reload: vi.fn(),
          answered: (target, text) =>
            t.host.answered(target.ticketId, target.key, text),
        },
      );
      let view: ReviewView;
      const t = setup({
        flow,
        conversation: {
          flow,
          tickets: () => [],
          open: vi.fn(),
          redraw: vi.fn(),
        },
        load: async () => revision('h1'),
        createView: (props) => (view = createReviewView(props)),
      });
      const pending = [comment('a')];
      savePending(t.store, ID, pending);
      await t.host.open(ID, detail);
      const root = view!.input as unknown as Node;
      const form = root.querySelector('.rv-form')!;
      const add = form.querySelector('.secondary')!;
      const input = form.querySelector('.chat-input')!;
      const remove = () =>
        root.querySelector('.rv-pending')!.querySelector('.link')!;
      form.submit();
      const counting = stage === '数えている';
      await vi.advanceTimersByTimeAsync(counting ? 0 : 6000);
      expect(flow.state().phase).toMatchObject(
        counting ? { kind: 'countdown' } : { what: 'sending' },
      );

      expect(remove().disabled).toBe(true);
      expect(add.disabled).toBe(true);
      input.value = '指摘 a';
      remove().click();
      add.click();
      form.submit(); // Enter は送信ボタンを通らない
      expect(input.value).toBe('指摘 a');
      input.value = '見た'; // 指摘にならない操作は、渡している間も効く
      form.submit();
      expect(input.value).toBe('');
      input.value = '指摘 a';
      expect(view!.comments()).toEqual(pending);
      expect(loadPending(t.store, ID)).toEqual(pending);

      if (counting) {
        await flow.cancel();
        expect(loadPending(t.store, ID)).toEqual(pending);
        expect(remove().disabled).toBe(false);
        remove().click();
      } else {
        sent.resolve();
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(view!.comments()).toEqual([]);
      expect(add.disabled).toBe(false);
      add.click();
      expect(view!.comments().map((c) => c.text)).toEqual(['指摘 a']);
    },
  );

  it.each([
    ['渡せる', '.secondary', {}],
    ['渡す相談が無い', '.chat-send', { consultFor: () => undefined }],
  ])(
    'ホームの返事を処理している間も、指摘は書き溜められる（%s）',
    async (_, button, over) => {
      stubDom();
      const flow = createReplyFlow(
        {
          interpretReply: () => new Promise(() => {}),
          sendTypedReply: vi.fn(),
          cancelTypedReply: vi.fn(),
          askTwin: vi.fn(),
        },
        {
          isShown: () => true,
          later: vi.fn(),
          reload: vi.fn(),
          answered: vi.fn(),
        },
      );
      let view: ReviewView;
      const t = setup({
        flow,
        conversation: {
          flow,
          tickets: () => [],
          open: vi.fn(),
          redraw: vi.fn(),
        },
        load: async () => revision('h1'),
        createView: (props) => (view = createReviewView(props)),
        ...over,
      });
      await t.host.open(ID, detail);
      void flow.submit('1', target, { place: 'home' });
      expect(flow.state().phase).toMatchObject({ kind: 'busy', place: 'home' });
      const root = view!.input as unknown as Node;
      const form = root.querySelector('.rv-form')!;
      const add = form.querySelector(button)!;
      expect(add.disabled).toBe(false);
      root.querySelector('.chat-input')!.value = '名前を直す';
      // 送信ボタンは type=submit なので、押すとフォームが送られる
      if (button === '.chat-send') form.submit();
      else add.click();
      expect(view!.comments().map((c) => c.text)).toEqual(['名前を直す']);
    },
  );

  it.each([
    ['数えている', 'h2', false],
    ['数えている', 'h1', false],
    ['文の解釈を待っている', 'h2', false],
    ['文の解釈を待っている', 'h1', true],
  ] as const)(
    '%s間に読み直す（先頭 %s）。送信する=%s',
    async (phase, next, shouldSend) => {
      stubDom();
      vi.useFakeTimers();
      const answer = Promise.withResolvers<ReplyInterpretation>();
      const api = {
        interpretReply: vi.fn(() => answer.promise),
        sendTypedReply: vi.fn(),
        cancelTypedReply: vi.fn(),
        askTwin: vi.fn(),
      };
      const flow = createReplyFlow(api, {
        isShown: (key) => t.host.isShown(key),
        later: vi.fn(),
        reload: vi.fn(),
        answered: vi.fn(),
      });
      let head = 'h1';
      let view: ReviewView;
      const t = setup({
        flow,
        conversation: {
          flow,
          tickets: () => [],
          open: vi.fn(),
          redraw: vi.fn(),
        },
        getTicket: async () => ({ ...detail, pullRequests: [{ ...pr, head }] }),
        load: async () => revision(head),
        createView: (props) => (view = createReviewView(props)),
      });
      const pending = [comment('a', { path: 'src/a.ts', line: 7 })];
      savePending(t.store, ID, pending);
      await t.host.open(ID, detail);
      const root = view!.root as unknown as Node;
      root.querySelector('.rv-form')!.submit();
      expect(api.interpretReply).toHaveBeenCalledWith(
        ID,
        10,
        '2. src/a.ts:7\n指摘 a',
      );
      const finish = async () => {
        answer.resolve({
          kind: 'answer',
          interpretationId: 'reply',
          option: 2,
          optionLabel: '直してほしい点を書く',
          understood: '指摘',
        });
        await vi.advanceTimersByTimeAsync(0);
      };
      if (phase === '数えている') {
        await finish();
        expect(flow.state().phase.kind).toBe('countdown');
      } else expect(flow.state().phase).toMatchObject({ what: 'interpreting' });
      head = next;
      await view!.reload(false);
      expect(t.host.isShown(KEY)).toBe(true);
      if (phase !== '数えている') await finish();
      await vi.advanceTimersByTimeAsync(6000);
      expect(api.sendTypedReply).toHaveBeenCalledTimes(shouldSend ? 1 : 0);
      if (!shouldSend) {
        expect(api.cancelTypedReply).toHaveBeenCalledWith(ID, 'reply');
        expect(view!.comments()).toEqual(pending);
        expect(loadPending(t.store, ID)).toEqual(pending);
      }
    },
  );

  it('最後の「見た」を付け外ししても、差分の横位置とボタンを保つ', async () => {
    stubDom();
    // 見えた扱いにして、差分をすぐ描く
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        disconnect() {}
        constructor(
          private notify: (
            entries: { target: Node; isIntersecting: boolean }[],
          ) => void,
        ) {}
        observe(target: Node) {
          this.notify([{ target, isIntersecting: true }]);
        }
      },
    );
    const result = revision('h1');
    if (!result.ok) throw new Error();
    result.diff.groups[0]!.files = ['a'];
    result.diff.files = [
      {
        path: 'a',
        oldPath: 'a',
        newPath: 'a',
        status: 'modified',
        binary: false,
        truncated: false,
        added: 1,
        removed: 0,
        hunks: [
          {
            header: '@@ -0,0 +1 @@',
            oldStart: 0,
            oldCount: 0,
            newStart: 1,
            newCount: 1,
            lines: [
              {
                kind: 'added',
                oldLine: null,
                newLine: 1,
                text: 'x'.repeat(300),
              },
            ],
          },
        ],
      },
    ];
    let view: ReviewView;
    const t = setup({
      load: async () => result,
      createView: (props) => (view = createReviewView(props)),
    });
    await t.host.open(ID, detail);
    const root = view!.root as unknown as Node;
    const seen = root.querySelector('.rv-seenb')!;
    root.querySelector('.rv-scroll')!.scrollLeft = 120;
    for (const marked of [true, false, true]) {
      seen.click();
      expect(root.querySelector('.rv-scroll')!.scrollLeft).toBe(120);
      expect(root.querySelector('.rv-seenb') === seen).toBe(true);
      expect(root.querySelector('.rv-gi')!.className.includes('seen')).toBe(
        marked,
      );
      expect(root.all().some((n) => n.textContent === 'マージの確認へ')).toBe(
        marked,
      );
      const saved = JSON.parse(t.store.getItem('twin.review.seen.' + ID)!) as {
        seen: number[];
      };
      expect(saved.seen).toEqual(marked ? [0] : []);
    }
  });

  it.each([true, false])(
    '先に GitHub が返る=%s。マージの確認に戻れ、見たボタンと差分は作り直さない',
    async (remoteFirst) => {
      stubDom();
      const remote = Promise.withResolvers<TicketDetail>();
      const local = Promise.withResolvers<TicketDiffResult>();
      const result = revision('h1');
      let view: ReviewView;
      const t = setup({
        getTicket: vi
          .fn()
          .mockResolvedValueOnce(detail)
          .mockReturnValue(remote.promise),
        load: vi
          .fn()
          .mockResolvedValueOnce(result)
          .mockReturnValue(local.promise),
        createView: (props) => (view = createReviewView(props)),
      });
      await t.host.open(ID, detail);
      const root = view!.root as unknown as Node;
      root.querySelector('.rv-seenb')!.click();
      const seen = root.querySelector('.rv-seenb');
      const summary = root.querySelector('.rv-summary');
      const ready = () =>
        root.all().some((n) => n.textContent === 'マージの確認へ');
      expect(ready()).toBe(true);
      const link = root.querySelector('.rv-foot')!.querySelector('.link');
      expect(link).toBeDefined();
      t.host.refresh();
      expect(root.querySelector('.rv-foot')!.querySelector('.link')).toBe(link);
      const reload = view!.reload(false);
      if (remoteFirst) {
        remote.resolve(detail);
        await remote.promise;
        local.resolve(result);
      } else {
        local.resolve(result);
        await reload;
        remote.resolve(detail);
      }
      await reload;
      await remote.promise;
      expect(ready()).toBe(true);
      expect(root.querySelector('.rv-seenb') === seen).toBe(true);
      expect(root.querySelector('.rv-summary') === summary).toBe(true);
    },
  );
});
