import { afterEach, describe, expect, it, vi } from 'vitest';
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
    children: Node[] = [];
    scrollLeft = 0;
    dataset = {};
    style = {};
    className = '';
    textContent = '';
    value = '';
    disabled = false;
    click = () => {};
    setAttribute(name: string) {
      if (name === 'disabled') this.disabled = true;
    }
    submit = () => {};
    addEventListener(
      type: string,
      fn: (e: { preventDefault: () => void }) => void,
    ) {
      if (type === 'click') this.click = () => fn({ preventDefault: vi.fn() });
      if (type === 'submit')
        this.submit = () => fn({ preventDefault: vi.fn() });
    }
    append(...nodes: Node[]) {
      this.children.push(...nodes);
    }
    replaceChildren() {
      this.children = [];
    }
    focus() {}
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
