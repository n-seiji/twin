import { describe, expect, it, vi } from 'vitest';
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

describe('片付け中の表示', () => {
  it.each(['completed', 'not_planned'] as const)(
    '閉じた後に一覧を読めなくても、ホームの数と一覧に反映する（%s）',
    async (reason) => {
      const first = t(1, 'review', { needsHuman: true });
      const second = t(2, 'review', { needsHuman: true });
      let tickets = [first, second];
      const counts: number[] = [];
      const actions = createTicketActions({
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
