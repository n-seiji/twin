import { describe, expect, it, vi } from 'vitest';
import { EMPTY_MEMORY } from '../src/renderer/consultation-queue';
import { createConsultLoader } from '../src/renderer/consult-loader';
import type {
  RunState,
  Ticket,
  TicketComment,
  TicketDetail,
} from '../src/shared/types';

const idle: RunState = { active: [], last: {} };
const ticket = (n: number, updatedAt = 'v1'): Ticket =>
  ({
    id: `me/app#${n}`,
    repo: 'me/app',
    number: n,
    title: `t${n}`,
    body: '',
    url: '',
    state: 'open',
    labels: [],
    stage: 'problem',
    route: ['problem', 'done'],
    needsHuman: true,
    updatedAt,
  }) as Ticket;

const high = (n: number): Ticket => ({
  ...ticket(n),
  priority: { urgent: true, important: true, reason: '', by: 'owner', at: '' },
});

const comment = (headline: string): TicketComment => ({
  id: 1,
  author: 'me',
  body: `<!-- twin:escalation id=e-1 reason=agent -->\n### 判断をお願いします\n\n**${headline}**\n\n#### 質問\nどちらですか？\n\n#### 選択肢\n1. A（推奨）\n2. B`,
  url: '',
  createdAt: '',
  byTwin: true,
  marker: { kind: 'escalation', attrs: { reason: 'agent' } },
  thumbsUp: 0,
  thumbsDown: 0,
});

const detail = (headline: string): TicketDetail =>
  ({
    ticket: ticket(1),
    comments: [comment(headline)],
    pullRequests: [],
    pullRequestErrors: [],
  }) as TicketDetail;

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(
  getTicket: (
    id: string,
    onMerge: (reason: string) => void,
  ) => Promise<TicketDetail>,
  tickets: Ticket[],
) {
  const changed = vi.fn();
  const loader = createConsultLoader({
    getTicket,
    tickets: () => tickets,
    runState: () => idle,
    changed,
    loaded: () => {},
  });
  return { loader, changed };
}

describe('createConsultLoader', () => {
  it('開いた面の読み取りを一覧にも使い、同じ課題を二重に読まない', async () => {
    const read = vi.fn(async () => detail('別の課題'));
    const ts = [ticket(1), ticket(2)];
    const { loader } = setup(read, ts);
    loader.loadDetails(ts[0]!.id);
    loader.accept(detail('開いた課題'));
    await flush();
    expect(read.mock.calls.map((c) => c[0])).toEqual([ts[1]!.id]);
    expect(loader.askOf(ts[0]!)?.headline).toBe('開いた課題');
  });
  it('1 件につき getTicket は 1 回で、見出しも詳細のコメントから作る', async () => {
    const getTicket = vi.fn(async () => detail('どちらにするか'));
    const ts = [ticket(1), ticket(2)];
    const { loader } = setup(getTicket, ts);
    loader.loadDetails();
    await flush();
    expect(getTicket).toHaveBeenCalledTimes(2);
    expect(loader.askOf(ts[0]!)).toMatchObject({
      headline: 'どちらにするか',
      recommended: 'A',
    });
    // 同じ更新日時のあいだは読み直さない
    loader.loadDetails();
    await flush();
    expect(getTicket).toHaveBeenCalledTimes(2);
  });

  it('同時に読むのは 3 件まで、一覧の並び順に始める', async () => {
    const started: string[] = [];
    const release: (() => void)[] = [];
    let running = 0;
    let peak = 0;
    const getTicket = (id: string) => {
      started.push(id);
      peak = Math.max(peak, ++running);
      return new Promise<TicketDetail>((resolve) =>
        release.push(() => {
          running--;
          resolve(detail(id));
        }),
      );
    };
    const ts = [1, 2, 3, 4, 5].map((n) => ticket(n));
    const { loader } = setup(getTicket, ts);
    loader.loadDetails();
    await flush();
    expect(started).toEqual(ts.slice(0, 3).map((t) => t.id));
    release.shift()!();
    await flush();
    expect(started).toHaveLength(4);
    while (release.length) {
      release.shift()!();
      await flush();
    }
    expect(started).toEqual(ts.map((t) => t.id));
    expect(peak).toBe(3);
  });

  it('1 件が失敗しても残りは読まれ、失敗は 5 分は試さない', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const getTicket = vi.fn(async (id: string) => {
      if (id.endsWith('#2')) throw new Error('boom');
      return detail('見出し');
    });
    const ts = [ticket(1), ticket(2), ticket(3)];
    const { loader } = setup(getTicket, ts);
    loader.loadDetails();
    await flush();
    expect(loader.detailOf(ts[0]!)).toBeDefined();
    expect(loader.detailOf(ts[2]!)).toBeDefined();
    expect(loader.errorOf(ts[1]!)).toContain('boom');
    loader.loadDetails();
    await flush();
    expect(getTicket).toHaveBeenCalledTimes(3);
  });

  it('更新日時が変わって読み直しているあいだは、前の見出しが残る。同じ日時でも送信前の情報に更新できる', async () => {
    let headline = '前の見出し';
    let gate: Promise<void> = Promise.resolve();
    const getTicket = vi.fn(async () => {
      await gate;
      return detail(headline);
    });
    const ts = [ticket(1)];
    const { loader } = setup(getTicket, ts);
    loader.loadDetails();
    await flush();
    expect(loader.askOf(ts[0]!)?.headline).toBe('前の見出し');

    let open!: () => void;
    gate = new Promise((r) => (open = r));
    headline = '新しい見出し';
    ts[0] = ticket(1, 'v2');
    loader.loadDetails();
    await flush();
    expect(loader.askOf(ts[0]!)?.headline).toBe('前の見出し');
    open();
    await flush();
    expect(loader.askOf(ts[0]!)?.headline).toBe('新しい見出し');

    loader.accept({ ...detail('送信前'), ticket: ts[0]! });
    expect(loader.askOf(ts[0]!)?.headline).toBe('送信前');
    loader.loadDetails();
    await flush();
    expect(getTicket).toHaveBeenCalledTimes(2);
    loader.forget(ts[0]!);
    loader.loadDetails();
    await flush();
    expect(getTicket).toHaveBeenCalledTimes(3);
  });
});

describe('相談の先頭の確定', () => {
  it('「あとで」にした相談は、優先度が高くても、答え済みに見える未読があれば先に出さない', async () => {
    const urgent = high(1);
    const other = ticket(2);
    other.answeredConsultation = 9;
    const { loader, reads } = load([urgent, other]);
    const first = () =>
      loader.homeQueue(
        { ...EMPTY_MEMORY, deferred: [{ id: urgent.id, updatedAt: 'v1' }] },
        () => false,
      )?.[0];
    reads[0]!(detail('急ぎ'));
    await flush();
    expect(first()).toBeUndefined();
    reads[1]!(detail('新しい相談'));
    await flush();
    expect(first()?.id).toBe(other.id);
  });
  it('同じ優先度の相談が並んでいて、未読が残っていれば待つ', async () => {
    const { first, reads } = load([high(1), high(2), ticket(3)]);
    reads[0]!(detail('A'));
    reads[1]!(detail('B'));
    await flush();
    expect(first()).toBeUndefined();
    reads[2]!(detail('C'));
    await flush();
    expect(first()?.id).toBe('me/app#1');
  });
  it('他の全件より優先度が高く、まとまらない相談なら、未読が残ってもすぐ出す', async () => {
    const urgent = high(3);
    const { first, reads } = load([ticket(1), ticket(2), urgent]);
    reads[0]!(detail('急ぎ'));
    await flush();
    expect(first()?.id).toBe(urgent.id);
    reads[1]!(merge('closed'));
    reads[2]!(merge('closed'));
    await flush();
    expect(first()?.id).toBe(urgent.id);
  });
  it('優先度が高くても、未読とまとまる可能性があれば待つ', async () => {
    const urgent = high(1);
    const { first, reads } = load([urgent, ticket(2)]);
    reads[0]!(merge('closed'));
    await flush();
    expect(first()).toBeUndefined();
    reads[1]!(merge('closed'));
    await flush();
    expect(first()?.tickets).toHaveLength(2);
  });
  function load(ts: Ticket[]) {
    const notices: ((reason: string) => void)[] = [];
    const reads: ((d: TicketDetail) => void)[] = [];
    const failures: ((e: Error) => void)[] = [];
    const { loader } = setup((_id, notify) => {
      notices.push(notify);
      return new Promise<TicketDetail>((resolve, reject) => {
        reads.push(resolve);
        failures.push(reject);
      });
    }, ts);
    loader.loadDetails();
    return {
      loader,
      notices,
      reads,
      failures,
      first: () => loader.homeQueue(EMPTY_MEMORY, () => false)?.[0],
    };
  }

  function merge(state: 'open' | 'closed' = 'open') {
    const d = detail('マージするか');
    const c = d.comments[0]!;
    c.marker!.attrs.reason = 'merge';
    const url = 'https://github.com/me/app/pull/7';
    c.body += '\n\n#### 見てほしいもの\n- [PR](' + url + ')';
    d.pullRequests = [
      { url, state, number: 7 } as TicketDetail['pullRequests'][number],
    ];
    return d;
  }

  it.each(['追加', '日時だけ更新', '回答済みの更新', '失敗'])(
    '別件の%sでも、選択肢と返答先を変えない',
    async (change) => {
      const other = ticket(2);
      if (change === '回答済みの更新') other.answeredConsultation = 1;
      const ts = change === '追加' ? [ticket(1)] : [ticket(1), other];
      const { loader, reads, failures, first } = load(ts);
      reads[0]!(detail('A'));
      reads[1]?.(merge());
      await flush();
      const shown = first()!;
      expect(shown.id).toBe(ts[0]!.id);
      ts[1] = { ...other, updatedAt: 'v2' };
      loader.loadDetails();
      expect(first()).toEqual(shown);
      if (change === '失敗') {
        const logger = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
          failures.at(-1)!(new Error('接続失敗'));
          await flush();
        } finally {
          logger.mockRestore();
        }
      } else {
        reads.at(-1)!(detail('B'));
        await flush();
      }
      expect(first()).toEqual(shown);
      expect(loader.detailOf(ts[0]!)?.parsed.headline).toBe('A');
    },
  );

  it('初回の1499msでは待ち、1500msで未読を含めた通常順に戻す', async () => {
    vi.useFakeTimers();
    try {
      const { reads, first } = load([ticket(1), ticket(2)]);
      reads[1]!(detail('B'));
      await vi.advanceTimersByTimeAsync(0);
      expect(first()).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1499);
      expect(first()).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(first()?.id).toBe('me/app#1');
      reads[0]!(merge());
      await vi.advanceTimersByTimeAsync(0);
      expect(first()?.id).toBe('me/app#2');
    } finally {
      vi.useRealTimers();
    }
  });

  it('判断待ちが一度ゼロなら、その後は待たない', () => {
    const ts: Ticket[] = [];
    const { loader, first } = load(ts);
    expect(first()).toBeUndefined();
    ts.push(ticket(1));
    loader.loadDetails();
    expect(first()?.id).toBe(ts[0]!.id);
  });

  it('優先度、古い順で最初の3件を読み始める', () => {
    const ts = [4, 3, 2, 1].map((n) => ticket(n, '2026-01-0' + n));
    ts[0]!.priority = {
      urgent: true,
      important: true,
      reason: '',
      by: 'owner',
      at: '',
    };
    const get = vi.fn(() => new Promise<TicketDetail>(() => {}));
    setup(get, ts).loader.loadDetails();
    expect(get.mock.calls.map((c) => c.at(0))).toEqual([
      'me/app#4',
      'me/app#1',
      'me/app#2',
    ]);
  });

  it('同じ課題の更新中に古い詳細を出さず、確認が変われば並べ直す', async () => {
    const ts = [ticket(1), ticket(2)];
    const { loader, reads, first } = load(ts);
    reads[0]!(detail('A'));
    reads[1]!(detail('B'));
    await flush();
    expect(first()?.id).toBe('me/app#1');
    ts[0] = ticket(1, 'v2');
    loader.loadDetails();
    expect(first()?.id).toBe('me/app#1');
    expect(first()?.tickets[0]).toBe(ts[0]);
    const newer = merge();
    newer.comments[0]!.id = 99;
    reads[2]!(newer);
    await flush();
    expect(first()?.id).toBe('me/app#2');
  });

  it('閉じた PR は読み終わるたびまとめ直す', async () => {
    const ts = [ticket(1), ticket(2)];
    const { loader, reads, first } = load(ts);
    reads[0]!(merge('closed'));
    reads[1]!(merge('closed'));
    await flush();
    expect(first()?.id).toBe('me/app#1 me/app#2');
    ts.push(ticket(3));
    loader.loadDetails();
    reads[2]!(merge('closed'));
    await flush();

    expect(first()?.id).toBe('me/app#1 me/app#2 me/app#3');
    ts[1]!.state = 'closed';
    expect(first()?.id).toBe('me/app#1 me/app#3');
    ts[0]!.needsHuman = false;
    expect(first()?.id).toBe('me/app#3');
  });

  it('未読の間は先頭を出さず、残りがマージ確認と分かったら、他の PR を待たずに出す', async () => {
    const { notices, reads, first } = load([ticket(1), ticket(2), ticket(3)]);
    reads[2]!(detail('選ぶ'));
    await flush();
    notices[0]!('merge');
    expect(first()).toBeUndefined();
    notices[1]!('merge');
    expect(first()?.id).toBe('me/app#3');
    reads[0]!(merge('closed'));
    await flush();
    expect(first()?.id).toBe('me/app#3');
    reads[1]!(merge('closed'));
    await flush();
    expect(first()?.id).toBe('me/app#3');
  });

  it('優先度が上のマージは待ち、閉じた PR のまとまりを最初から正しく出す', async () => {
    const one = ticket(1);
    one.priority = {
      urgent: true,
      important: true,
      at: '',
      reason: '',
      by: 'owner',
    };
    const { notices, reads, first } = load([one, ticket(2), ticket(3)]);
    notices[0]!('merge');
    notices[1]!('merge');
    reads[2]!(detail('選ぶ'));
    await flush();
    expect(first()).toBeUndefined();
    reads[0]!(merge('closed'));
    await flush();
    expect(first()).toBeUndefined();
    reads[1]!(merge('closed'));
    await flush();
    expect(first()).toMatchObject({ id: 'me/app#1 me/app#2', closed: true });
  });

  it('答え済みに見える課題も、新しい別の相談かもしれない間は待つ', async () => {
    const one = ticket(1);
    one.answeredConsultation = 90;
    const { reads, first } = load([one, ticket(2)]);
    reads[1]!(detail('先に読めたもの'));
    await flush();
    expect(first()).toBeUndefined();
    reads[0]!(detail('新しい相談'));
    await flush();
    expect(first()?.id).toBe(one.id);
  });

  it('一覧が途中で更新されたら古い途中通知を使わず、新しい版を読む', async () => {
    const ts = [ticket(1), ticket(2)];
    const { loader, notices, reads, first } = load(ts);
    ts[0] = ticket(1, 'v2');
    loader.loadDetails();
    notices[0]!('merge');
    reads[1]!(detail('先に読めたもの'));
    await flush();
    expect(first()).toBeUndefined();
    reads[0]!(merge());
    await flush();
    expect(first()).toBeUndefined();
    expect(reads).toHaveLength(3);
    reads[2]!(detail('別の相談'));
    await flush();
    expect(first()?.id).toBe(ts[0]!.id);
  });
});

it('面で読んだ相談にコメントが無ければ理由を残す', () => {
  const t = ticket(1);
  const { loader } = setup(vi.fn(), [t]);
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  loader.accept({ ...detail(''), comments: [] });
  expect(log).toHaveBeenCalledWith(
    expect.stringContaining(t.id),
    '相談のコメントがありません',
  );
  log.mockRestore();
  expect(loader.errorOf(t)).toBe('相談のコメントがありません');
});

it('古い面の結果が一覧の新しい読み取りを取り消さない', async () => {
  const t = ticket(1, 'v2');
  const { loader } = setup(async () => ({ ...detail('新'), ticket: t }), [t]);
  loader.loadDetails();
  loader.accept(detail('旧'));
  await flush();
  expect(loader.detailOf(t)?.escalation.body).toContain('新');
});

it('同じ更新日時でも進行中の一覧の応答を捨てない', async () => {
  const t = ticket(1);
  const { loader } = setup(async () => detail('後から開始'), [t]);
  loader.loadDetails();
  loader.accept(detail('先に開始'));
  await flush();
  expect(loader.askOf(t)?.headline).toBe('後から開始');
});

it.each(['取得中', '取得済み'])(
  '一覧が古い版の%sでも面で読んだ新しい相談を残す',
  async (state) => {
    const old = ticket(1, '2026-12-07T00:00:00Z');
    const fresh = ticket(1, '2026-12-07T01:00:00Z');
    const read = vi.fn(async () => ({ ...detail('古い相談'), ticket: old }));
    const { loader } = setup(read, [old]);
    loader.loadDetails();
    if (state === '取得済み') await flush();
    loader.accept({ ...detail('新しい相談'), ticket: fresh });
    await flush();
    loader.loadDetails();
    await flush();
    expect(loader.detailOf(fresh)?.escalation.body).toContain('新しい相談');
    expect(read).toHaveBeenCalledTimes(1);
  },
);

it('一覧が遅れている間に古い面が返っても新しい相談を巻き戻さない', () => {
  const old = ticket(1, '2026-12-07T00:00:00Z');
  const fresh = ticket(1, '2026-12-07T01:00:00Z');
  const { loader } = setup(vi.fn(), [old]);
  loader.accept({ ...detail('新しい相談'), ticket: fresh });
  loader.accept({ ...detail('古い相談'), ticket: old });
  expect(loader.detailOf(fresh)?.escalation.body).toContain('新しい相談');
});

it('一覧より古い応答では相談を通知しない', () => {
  const listed = ticket(1, '2026-12-08T00:00:00Z');
  const { loader } = setup(vi.fn(), [listed]);
  loader.accept({
    ...detail('古い相談'),
    ticket: ticket(1, '2026-12-07T00:00:00Z'),
  });
  expect(loader.askOf(listed)).toBeUndefined();
});
