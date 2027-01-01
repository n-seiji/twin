import { afterEach, vi, describe, expect, it } from 'vitest';
import {
  createPaneRefresh,
  createTicketDetails,
  shouldRefreshPane,
  sameDetail,
  withLatestPriority,
  paneScroll,
} from '../src/renderer/ticket-details';
import { ticket } from './chat-fixtures';
import type { TicketDetail } from '../src/shared/types';

const t = ticket({ needsHuman: true, updatedAt: '2026-12-30T12:00:00Z' });
const detail: TicketDetail = {
  ticket: t,
  comments: [],
  pullRequests: [],
  pullRequestErrors: [],
};

describe('チケットを選んだときに先に見せる詳細', () => {
  it('一覧と同じ版だけ出し、答えを渡した相談は出し直さない', () => {
    const cache = createTicketDetails(vi.fn());
    cache.put(detail);
    expect(cache.get(t)).toEqual(detail);
    expect(
      cache.get({ ...t, updatedAt: '2026-12-30T12:00:01Z' }),
    ).toBeUndefined();
    expect(cache.get({ ...t, answeredConsultation: 123 })).toBeUndefined();
  });

  it('GitHub の更新日時が変わらなくても一覧で付け直した優先度を使う', () => {
    const cache = createTicketDetails(vi.fn());
    cache.put(detail);
    const priority = {
      urgent: true,
      important: false,
      reason: '',
      by: 'owner' as const,
      at: '2026-12-31T00:00:00Z',
    };
    expect(cache.get({ ...t, priority })?.ticket.priority).toEqual(priority);
    expect(detail.ticket.priority).toBeUndefined();
  });

  it('読み直しの途中で押した優先度を表示し、逆に詳細が新しければ詳細を採る', () => {
    const old = {
      urgent: false,
      important: false,
      reason: '',
      by: 'owner' as const,
      at: '2026-12-31T00:00:00Z',
    };
    const fresh = { ...old, urgent: true, at: '2026-12-31T00:00:01Z' };
    const updated = { ...t, body: '変わった本文', priority: old };
    expect(withLatestPriority(updated, fresh)).toEqual({
      ...updated,
      priority: fresh,
    });
    const cache = createTicketDetails(vi.fn());
    cache.put({ ...detail, ticket: { ...t, priority: fresh } });
    expect(cache.get({ ...t, priority: old })?.ticket.priority).toEqual(fresh);
  });

  it('記録の更新では末尾を追い、読み返し中や相談の表示中は位置を保つ', () => {
    const state = {
      reopened: false,
      hadConsult: false,
      consult: false,
      atBottom: true,
    };
    expect(paneScroll(state)).toBe('bottom');
    expect(paneScroll({ ...state, atBottom: false })).toBe('keep');
    expect(paneScroll({ ...state, consult: true, hadConsult: true })).toBe(
      'keep',
    );
    expect(paneScroll({ ...state, consult: true })).toBe('top');
    expect(paneScroll({ ...state, atBottom: false, reopened: true })).toBe(
      'bottom',
    );
  });

  it('相談の読み取り中に届いた新しい詳細を上書きしない', async () => {
    const cache = createTicketDetails(async () => detail);
    const earlier = cache.load(t.id);
    const fresh = { ...detail, pullRequestErrors: ['取得失敗'] };
    cache.put(fresh);
    await earlier;
    expect(cache.get(t)).toEqual(fresh);
  });

  it('一覧から消えたときは読みかけの結果も捨てる', async () => {
    const cache = createTicketDetails(async () => detail);
    const pending = cache.load(t.id);
    cache.retain([]);
    await pending;
    expect(cache.get(t)).toBeUndefined();
  });

  it('Issue の更新日時が同じでも PR の読み取り結果が変われば面を更新する', () => {
    expect(sameDetail(detail, structuredClone(detail))).toBe(true);
    expect(
      sameDetail(detail, { ...detail, pullRequestErrors: ['取得失敗'] }),
    ).toBe(false);
  });
});

describe('行で止まったときの先読み', () => {
  const row = { ...t, needsHuman: false };
  const result = { ...detail, ticket: row };
  const visible = () => true;
  function setup() {
    vi.useFakeTimers();
    const read = vi.fn(async () => result);
    const cache = createTicketDetails(read);
    return { cache, read };
  }
  afterEach(() => {
    vi.useRealTimers();
  });
  it('通過した行、隠れた画面、相談、既に読んだ行を読まない', async () => {
    const { cache, read } = setup();
    const leave = cache.warm(row, visible);
    await vi.advanceTimersByTimeAsync(120);
    leave();
    await vi.advanceTimersByTimeAsync(200);
    cache.warm(row, () => false);
    await vi.advanceTimersByTimeAsync(200);
    cache.warm(t, visible);
    await vi.advanceTimersByTimeAsync(200);
    cache.put(result);
    cache.warm(row, visible);
    await vi.advanceTimersByTimeAsync(200);
    expect(read).not.toHaveBeenCalled();
  });
  const fresh = {
    ...result,
    ticket: {
      ...row,
      updatedAt: 'v2',
      stage: 'review' as const,
      needsHuman: true,
    },
  };
  it('先読み直後でも押したときの変更が届く', async () => {
    const { cache, read } = setup();
    cache.warm(row, visible);
    await vi.advanceTimersByTimeAsync(200);
    expect(cache.get(row)).toEqual(result);
    read.mockResolvedValueOnce(fresh);
    expect(await cache.load(row.id)).toEqual(fresh);
    expect(cache.get(fresh.ticket)).toEqual(fresh);
  });
  it('先読みが返らなくても押せて、30 秒後は別の行も読める', async () => {
    const { cache, read } = setup();
    read.mockReturnValueOnce(new Promise(() => {}));
    cache.warm(row, visible);
    await vi.advanceTimersByTimeAsync(125);
    expect(await cache.load(row.id)).toEqual(result);
    const other = { ...row, id: 'other' };
    cache.warm(other, visible);
    await vi.advanceTimersByTimeAsync(200);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30000);
    cache.warm(other, visible);
    await vi.advanceTimersByTimeAsync(200);
    expect(read).toHaveBeenCalledTimes(3);
  });
  async function race() {
    const { cache, read } = setup();
    const warm = Promise.withResolvers<typeof result>();
    const next = Promise.withResolvers<TicketDetail>();
    read.mockReturnValueOnce(warm.promise).mockReturnValueOnce(next.promise);
    cache.warm(row, visible);
    await vi.advanceTimersByTimeAsync(150);
    const preview = { current: vi.fn(() => row), show: vi.fn() };
    const opened = cache.load(row.id, undefined, preview);
    expect(read).toHaveBeenCalledTimes(2);
    return { cache, read, warm, next, opened, preview };
  }
  it('途中で押して先読みが先着したら、先に表示し、新しい結果だけを保存する', async () => {
    const { warm, next, opened, preview, cache } = await race();
    warm.resolve(result);
    await vi.advanceTimersByTimeAsync(0);
    expect(preview.show).toHaveBeenCalledWith(result);
    next.resolve(fresh);
    expect(await opened).toEqual(fresh);
    expect(cache.get(fresh.ticket)).toEqual(fresh);
  });
  it.each([
    '新しい取得が先着',
    '一覧を更新',
    '一覧から消えた',
    '別の課題に移動',
    '先読み失敗',
    '新しい取得が失敗',
  ])('%sなら先読みを出さない', async (reason) => {
    const { warm, next, opened, preview, cache } = await race();
    if (reason === '新しい取得が先着') {
      next.resolve(fresh);
      await opened;
    }
    if (reason === '一覧を更新') {
      cache.retain([fresh.ticket]);
      preview.current.mockReturnValue(fresh.ticket);
    }
    if (reason === '一覧から消えた') cache.retain([]);
    if (reason === '別の課題に移動')
      preview.current.mockReturnValue({ ...row, id: 'other' });
    if (reason === '新しい取得が失敗') {
      next.reject(new Error('failed'));
      await expect(opened).rejects.toThrow('failed');
    }
    if (reason === '先読み失敗') warm.reject(new Error('offline'));
    else warm.resolve(result);
    await vi.advanceTimersByTimeAsync(0);
    expect(preview.show).not.toHaveBeenCalled();
    next.resolve(fresh);
    if (reason !== '新しい取得が失敗') expect(await opened).toEqual(fresh);
    expect(cache.get(row)).toBeUndefined();
  });
  it('通常の取得中には先読みしない', async () => {
    const { cache, read } = setup();
    const pending = Promise.withResolvers<typeof result>();
    read.mockReturnValueOnce(pending.promise);
    const opened = cache.load(row.id);
    cache.warm(row, visible);
    await vi.advanceTimersByTimeAsync(200);
    pending.resolve(result);
    await opened;
    expect(read).toHaveBeenCalledTimes(1);
  });
  it('失敗直後に先読みを繰り返さず、押したときは読む', async () => {
    const { cache, read } = setup();
    read.mockRejectedValueOnce(new Error('offline'));
    cache.warm(row, visible);
    await vi.advanceTimersByTimeAsync(200);
    cache.warm(row, visible);
    await vi.advanceTimersByTimeAsync(200);
    expect(read).toHaveBeenCalledTimes(1);
    expect(await cache.load(row.id)).toEqual(result);
  });
});

describe('一覧を読んだ後の面', () => {
  const next = { ...t, updatedAt: 'next' };
  it('同じ版は手動の時だけ。優先度の保存でも読み直さない', () => {
    expect(shouldRefreshPane(t, t, undefined, false)).toBe(false);
    expect(
      shouldRefreshPane(
        {
          ...t,
          priority: {
            urgent: true,
            important: true,
            at: '',
            reason: '',
            by: 'owner',
          },
        },
        t,
        undefined,
        false,
      ),
    ).toBe(false);
    expect(shouldRefreshPane(t, t, undefined, true)).toBe(true);
  });
  it('更新日時と返答済みの確認を比べ、開いていない面には使わない', () => {
    expect(shouldRefreshPane(next, t, undefined, false)).toBe(true);
    expect(
      shouldRefreshPane(
        { ...t, answeredConsultation: 42 },
        t,
        undefined,
        false,
      ),
    ).toBe(true);
    expect(
      shouldRefreshPane(next, { ...t, id: 'other' }, undefined, true),
    ).toBe(false);
  });
  it('失敗した版は手動か次の変更で再試行する', () => {
    expect(shouldRefreshPane(next, t, next, false)).toBe(false);
    expect(shouldRefreshPane(next, t, next, true)).toBe(true);
    expect(
      shouldRefreshPane({ ...next, updatedAt: 'later' }, t, next, false),
    ).toBe(true);
  });
});

describe('一覧と面の読み取り', () => {
  it('PR 表示中と相談を忘れた後も、面が読まないなら一覧で読む', () => {
    const load = vi.fn();
    const pane = createPaneRefresh(load);
    pane.loadList();
    expect(load).toHaveBeenCalledWith(undefined);
    expect(pane.deferHidden(t.id, false)).toBe(true);
    pane.loadList();
    expect(load.mock.calls).toEqual([[undefined], [undefined]]);
  });
  it('隠れている間の実行停止を同じ版でも復帰時に一度反映する', () => {
    const pane = createPaneRefresh(vi.fn());
    pane.deferHidden(t.id, false);
    expect(pane.resume(t.id)).toBe(true);
    expect(pane.resume(t.id)).toBe(false);
  });
  it('面の読み取り中だけ一覧で同じ課題を省き、失敗しても一覧に戻す', async () => {
    const load = vi.fn();
    const pane = createPaneRefresh(load);
    const read = pane.read(t.id, async () => {
      throw Error('失敗');
    });
    pane.loadList();
    await expect(read).rejects.toThrow('失敗');
    expect(load.mock.calls).toEqual([[t.id], [undefined]]);
  });
  it('読み取り中に変換が始まっても確定後に最新の面を描く', async () => {
    const pane = createPaneRefresh(vi.fn());
    const show = vi.fn();
    const read = pane.read(t.id, async () => {
      await Promise.resolve();
      pane.show(() => show('旧'));
      pane.show(() => show('新'));
    });
    pane.compositionStart({ isConnected: true });
    await read;
    expect(show).not.toHaveBeenCalled();
    pane.compositionEnd();
    await new Promise((r) => setTimeout(r, 0));
    expect(show.mock.calls).toEqual([['新']]);
  });
});
