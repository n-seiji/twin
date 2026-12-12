import { describe, expect, it, vi } from 'vitest';
import type { Ticket } from '../src/shared/types';
import type { ReplyTarget } from '../src/renderer/reply-flow';
import {
  createReviewHost,
  type ReviewHostDeps,
} from '../src/renderer/review-host';
import {
  composeFixReply,
  type ReviewComment,
} from '../src/renderer/review-send';
import { loadPending, savePending } from '../src/renderer/review-store';
import type { ReviewView } from '../src/renderer/review-view';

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

function setup(over: Partial<ReviewHostDeps> = {}) {
  const store = memory();
  const detailRoot = { append: vi.fn() };
  const diagramRoot = { hidden: false };
  const flow = {
    leave: vi.fn(),
    draft: vi.fn(() => ''),
    setDraft: vi.fn(),
  };
  const views: ReviewView[] = [];
  const createView = vi.fn((): ReviewView => {
    let comments: readonly ReviewComment[] = loadPending(store, ID);
    const view: ReviewView = {
      root: { remove: vi.fn() } as unknown as HTMLElement,
      input: { id: 'input' } as unknown as HTMLElement,
      reload: vi.fn(async () => undefined),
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
    diagramRoot: diagramRoot as unknown as HTMLElement,
    tickets: () => [{ id: ID } as Ticket],
    selected: () => selected,
    consultFor: () =>
      consult && { target, isMerge: true, optionNumber: consult.optionNumber },
    flow: flow as never,
    conversation: {} as never,
    store,
    getTicket: vi.fn(async () => ({ pullRequests: [] })),
    load: vi.fn(),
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
    diagramRoot,
    select: (id: string | undefined) => (selected = id),
    setConsult: (c: typeof consult) => (consult = c),
    setVisible: (v: boolean) => (visible = v),
  };
}

describe('画面を開く', () => {
  it('開くと、ほかの場所で数えていた返答を取り消してから、画面を作り、ダイヤを隠す', async () => {
    const t = setup();
    await t.host.open(ID);
    expect(t.flow.leave).toHaveBeenCalled();
    expect(t.deps.createView).toHaveBeenCalledTimes(1);
    expect(t.diagramRoot.hidden).toBe(true);
    expect(t.host.isOpen()).toBe(true);
    expect(t.deps.changed).toHaveBeenCalled();
  });

  it('PR を読んでいるあいだに別のチケットを選んだら、開かない（見出しが別のチケットのままにならない）', async () => {
    let release: (v: { pullRequests: [] }) => void = () => undefined;
    const t = setup({
      getTicket: vi.fn(
        () => new Promise((r) => (release = r as typeof release)),
      ),
    });
    const opening = t.host.open(ID);
    t.select('me/app#2');
    release({ pullRequests: [] });
    await opening;
    expect(t.deps.createView).not.toHaveBeenCalled();
    expect(t.host.isOpen()).toBe(false);
    expect(t.diagramRoot.hidden).toBe(false);
  });

  it('PR を読んでいるあいだに閉じたら（選び直しで閉じる）、開かない', async () => {
    let release: (v: { pullRequests: [] }) => void = () => undefined;
    const t = setup({
      getTicket: vi.fn(
        () => new Promise((r) => (release = r as typeof release)),
      ),
    });
    const opening = t.host.open(ID);
    t.host.close();
    release({ pullRequests: [] });
    await opening;
    expect(t.deps.createView).not.toHaveBeenCalled();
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
  });
});

describe('閉じる', () => {
  it('閉じると、数えている返答を取り消し、画面を捨て、ダイヤを戻す', async () => {
    const t = setup();
    await t.host.open(ID);
    t.flow.leave.mockClear();
    t.host.close();
    expect(t.flow.leave).toHaveBeenCalledTimes(1);
    expect(t.views[0]!.dispose).toHaveBeenCalled();
    expect(t.views[0]!.root.remove).toHaveBeenCalled();
    expect(t.diagramRoot.hidden).toBe(false);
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
