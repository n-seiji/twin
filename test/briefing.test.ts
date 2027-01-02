import { describe, expect, it } from 'vitest';
import { DEFAULT_ROUTES } from '../src/core/domain';
import { DEFAULT_CONFIG } from '../src/core/home';
import {
  EMPTY_BRIEFING,
  briefingOf,
  budgetMessage,
} from '../src/renderer/briefing';
import type { Briefing } from '../src/renderer/briefing';
import type { Consultation } from '../src/renderer/consultation-queue';
import { countsOf, type ListContext } from '../src/renderer/ticket-list';
import type { Stage, Ticket, TicketAsk } from '../src/shared/types';

// 2026-12-19 12:00（この環境の時刻）。「今日」は、この日の 0 時から 24 時
const overview = {
  config: DEFAULT_CONFIG,
  home: '/tmp/example',
  spentThisMonthUsd: DEFAULT_CONFIG.claude.monthly_budget_usd,
};
const reached = budgetMessage(overview);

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
    running?: string[];
    queued?: string[];
    headlines?: Record<number, string>;
    answeredNow?: (t: Ticket) => boolean;
  } = {},
): ListContext => ({
  runState: {
    active: [
      ...(opts.running ?? []).map((ticket) => ({
        ticket,
        phase: 'running' as const,
      })),
      ...(opts.queued ?? []).map((ticket) => ({
        ticket,
        phase: 'queued' as const,
      })),
    ],
    last: {},
  },
  askOf: (x): TicketAsk | undefined => {
    const headline = opts.headlines?.[x.number];
    return headline === undefined ? undefined : { headline };
  },
  answeredNow: opts.answeredNow,
  autoWaiting: new Map(),
  now: NOW,
});

const plain = (b: Briefing): string =>
  b.map((s) => ('ref' in s ? s.ref : s.text)).join('');

/** ホームの相談の列の先頭（カードに出ているもの）。並べ方は consultation-queue のテストが見る */
const head = (...tickets: Ticket[]): Consultation => ({
  id: tickets.map((x) => x.id).join(' '),
  tickets,
  group: 'stuck',
  closed: false,
  why: '',
  deferred: false,
});

const say = (tickets: Ticket[], c: ListContext = ctx(), first?: Consultation) =>
  plain(briefingOf(tickets, c, first));

const owner = (n: number, over: Partial<Ticket> = {}) =>
  t(n, 'review', { needsHuman: true, ...over });
const closedToday = (n: number, over: Partial<Ticket> = {}) =>
  t(n, 'done', {
    state: 'closed',
    closedAt: hoursAgo(2),
    updatedAt: hoursAgo(2),
    ...over,
  });

describe('briefingOf: 動いているもの', () => {
  it('実行中と順番待ちを、番号と段階つきで言う', () => {
    const tickets = [t(31, 'implementation'), t(32, 'problem')];
    expect(
      say(tickets, ctx({ running: ['me/app#31'], queued: ['me/app#32'] })),
    ).toBe(
      'おかえりなさい。いま 2 件を進めています（#31 は実装の段階、#32 は順番待ち）。',
    );
  });

  it('1 件だけのときも同じ形で言う', () => {
    expect(
      say([t(31, 'implementation')], ctx({ running: ['me/app#31'] })),
    ).toBe('おかえりなさい。いま 1 件を進めています（#31 は実装の段階）。');
  });

  it('順番待ちしかないときは、進めているとは言わない', () => {
    expect(
      say(
        [t(32, 'problem'), t(33, 'problem')],
        ctx({ queued: ['me/app#32', 'me/app#33'] }),
      ),
    ).toBe('おかえりなさい。いま 2 件が順番を待っています（#32、#33）。');
  });

  it('4 件以上は、3 件まで名前を言い、残りは件数にする（実行中が先）', () => {
    const tickets = [1, 2, 3, 4, 5].map((n) => t(n, 'implementation'));
    const text = say(
      tickets,
      ctx({
        running: ['me/app#4', 'me/app#5'],
        queued: ['me/app#1', 'me/app#2', 'me/app#3'],
      }),
    );
    expect(text).toBe(
      'おかえりなさい。いま 5 件を進めています（#4 は実装の段階、#5 は実装の段階、#1 は順番待ち、ほか 2 件）。',
    );
  });

  it('調べるだけの種類は、その種類の言い方で段階を言う', () => {
    const tickets = [t(7, 'problem', { kind: 'investigation' })];
    expect(say(tickets, ctx({ running: ['me/app#7'] }))).toContain(
      '#7 は調査の段階',
    );
  });
});

describe('briefingOf: あなたの返事を待っているもの', () => {
  it('件数と、カードに出ている先頭の相談を、見出しつきで言う（更新の古さでは選ばない）', () => {
    const tickets = [
      owner(13, { updatedAt: hoursAgo(30) }),
      owner(26, { updatedAt: hoursAgo(2) }),
    ];
    expect(
      say(
        tickets,
        ctx({ headlines: { 13: '古い相談', 26: 'PR #5 をマージしてよいか' } }),
        head(tickets[1]!),
      ),
    ).toBe(
      'おかえりなさい。あなたの返事を待っているのが 2 件あります。先に聞きたいのは #26 の『PR #5 をマージしてよいか』です。',
    );
  });

  it('見出しを読めていないときは、番号だけを言う', () => {
    const tickets = [owner(1), owner(3)];
    expect(say(tickets, ctx(), head(tickets[1]!))).toBe(
      'おかえりなさい。あなたの返事を待っているのが 2 件あります。先に聞きたいのは #3 です。',
    );
  });

  it('1 件のときは、その 1 件を言う', () => {
    const one = owner(3);
    expect(
      say([one], ctx({ headlines: { 3: '許可してよいか' } }), head(one)),
    ).toBe(
      'おかえりなさい。あなたの返事を待っているのは、#3 の『許可してよいか』です。',
    );
    expect(say([one], ctx(), head(one))).toBe(
      'おかえりなさい。あなたの返事を待っているのは、#3 です。',
    );
  });

  it('相談の列がまだ無いときは、件数だけを言う', () => {
    expect(say([owner(3), owner(4)])).toBe(
      'おかえりなさい。あなたの返事を待っているのが 2 件あります。',
    );
    expect(say([owner(3)])).toBe(
      'おかえりなさい。あなたの返事を待っているのが 1 件あります。',
    );
  });

  it('見出しの頭の段階の名前は、声に出さない', () => {
    const one = owner(3, { stage: 'implementation' });
    expect(
      say(
        [one],
        ctx({ headlines: { 3: '実装: どの方針で進めるか' } }),
        head(one),
      ),
    ).toBe(
      'おかえりなさい。あなたの返事を待っているのは、#3 の『どの方針で進めるか』です。',
    );
    // 段階の名前ではない頭の言葉と、段階の名前だけの見出しは、そのまま言う
    expect(
      say([one], ctx({ headlines: { 3: '方針: どうするか' } }), head(one)),
    ).toContain('『方針: どうするか』');
    expect(say([one], ctx({ headlines: { 3: '実装:' } }), head(one))).toContain(
      '『実装:』',
    );
  });

  it('答えを渡したばかりのものや、動いているものは数えない（帯の件数と同じ）', () => {
    const tickets = [owner(1), owner(2), owner(3, { updatedAt: hoursAgo(50) })];
    const c = ctx({
      running: ['me/app#2'],
      answeredNow: (x) => x.number === 3,
    });
    expect(countsOf(tickets, c).owner).toBe(1);
    expect(say(tickets, c, head(tickets[0]!))).toContain(
      'あなたの返事を待っているのは、#1 です',
    );
  });
});

describe('briefingOf: 今日終わったもの', () => {
  it('今日閉じたものを、新しい順に言う', () => {
    const tickets = [
      closedToday(15, { closedAt: hoursAgo(5), updatedAt: hoursAgo(5) }),
      closedToday(16, { closedAt: hoursAgo(1), updatedAt: hoursAgo(1) }),
    ];
    expect(say(tickets)).toBe(
      'おかえりなさい。今日は 2 件終わりました（#16、#15）。',
    );
  });

  it('昨日閉じたもの、開いたままの完了は言わない', () => {
    const tickets = [
      closedToday(1, { closedAt: hoursAgo(30) }),
      t(2, 'done', { closedAt: undefined }),
    ];
    expect(say(tickets)).toBe(EMPTY_BRIEFING);
  });

  it('4 件以上は、3 件まで名前を言い、残りは件数にする', () => {
    const tickets = [1, 2, 3, 4].map((n) => closedToday(n));
    expect(say(tickets)).toBe(
      'おかえりなさい。今日は 4 件終わりました（#1、#2、#3、ほか 1 件）。',
    );
  });
});

describe('briefingOf: 全体', () => {
  it('持ち主の実際の形（待っているのが 7 件、動いているのは 0 件、今日終わったのが 1 件）', () => {
    const tickets = [
      owner(3, { updatedAt: hoursAgo(80) }),
      ...[4, 5, 6, 7, 8, 9].map((n) => owner(n, { updatedAt: hoursAgo(n) })),
      closedToday(15),
    ];
    expect(
      say(
        tickets,
        ctx({ headlines: { 3: 'PR #5 をマージしてよいか' } }),
        head(tickets[0]!),
      ),
    ).toBe(
      'おかえりなさい。あなたの返事を待っているのが 7 件あります。先に聞きたいのは #3 の『PR #5 をマージしてよいか』です。今日は 1 件終わりました（#15）。',
    );
  });

  it('動いているもの、待っているもの、終わったものを、この順に 3 文で言う', () => {
    const tickets = [
      t(31, 'implementation'),
      owner(3),
      owner(4, { updatedAt: hoursAgo(9) }),
      closedToday(15),
    ];
    expect(
      say(tickets, ctx({ running: ['me/app#31'] }), head(tickets[2]!)),
    ).toBe(
      'おかえりなさい。いま 1 件を進めています（#31 は実装の段階）。あなたの返事を待っているのが 2 件あります。先に聞きたいのは #4 です。今日は 1 件終わりました（#15）。',
    );
  });

  it('途中で止まったままのものを、返事待ちのあとに段階つきで言う', () => {
    expect(
      say(
        [t(1, 'review'), t(4, 'implementation'), owner(3)],
        ctx(),
        head(owner(3)),
      ),
    ).toBe(
      'おかえりなさい。あなたの返事を待っているのは、#3 です。止まったままのものが 2 件あります（#1 はレビューの段階、#4 は実装の段階）。',
    );
  });

  it('まだ始めていないもの、自動で続きを待っているものは、止まったとは言わない', () => {
    expect(
      say([t(2, 'problem', { kind: undefined }), t(5, 'report')], {
        ...ctx(),
        autoWaiting: new Map([['me/app#5', 'ci']]),
      }),
    ).toBe(EMPTY_BRIEFING);
  });

  it('答え終えた相談のチケットは、一覧が追いつくまでのあいだも、止まったとは言わない', () => {
    expect(say([owner(3)], ctx({ answeredNow: () => true }))).toBe(
      EMPTY_BRIEFING,
    );
  });

  it('何も言うことが無いときは、次にできることを言う', () => {
    expect(say([])).toBe(
      'いま進めているものはありません。新しい課題を渡すか、ほかに聞きたいことを書いてください。',
    );
  });

  it('集計不能なら上限が 0 でも予算を上げるよう案内しない', () => {
    const message = budgetMessage({
      ...overview,
      spentThisMonthUsd: null,
      config: {
        ...DEFAULT_CONFIG,
        claude: { ...DEFAULT_CONFIG.claude, monthly_budget_usd: 0 },
      },
    });
    const text = plain(briefingOf([], ctx(), undefined, message));
    expect(text).toContain('集計できません');
    expect(text).not.toContain('上限');
  });
  it('書き込み失敗ならホームでも直し方を伝える', () => {
    const note = budgetMessage({
      ...overview,
      costError: '空き容量を増やしてください。',
    });
    expect(plain(briefingOf([], ctx(), undefined, note))).toContain('空き容量');
    expect(note).not.toContain('上限は');
  });
  it('月の上限の案内の「手順と任せ方」だけを、上限の欄へのリンクにする', () => {
    const b = briefingOf([], ctx(), undefined, reached);
    expect(b.filter((s) => 'to' in s)).toEqual([
      { text: '手順と任せ方', to: 'budget' },
    ]);
    const other = briefingOf([], ctx(), undefined, '費用を集計できません。');
    expect(other.some((s) => 'to' in s)).toBe(false);
  });
  it('月の上限に達しているときは、次の段階へ進めないことと直し方を、最初に言う', () => {
    const text = plain(
      briefingOf([t(4, 'implementation')], ctx(), undefined, reached),
    );
    expect(text).toBe(
      'おかえりなさい。今月の費用が上限に達しているので、分身は次の段階へ進めません。上限は「手順と任せ方」で変えられます。止まったままのものが 1 件あります（#4 は実装の段階）。',
    );
  });

  it('月の上限に達していても、いまの段階を終えるまで動いているものは、進めていると言う', () => {
    expect(
      plain(
        briefingOf(
          [t(31, 'implementation')],
          ctx({ running: ['me/app#31'] }),
          undefined,
          reached,
        ),
      ),
    ).toBe(
      'おかえりなさい。今月の費用が上限に達しているので、分身は次の段階へ進めません。上限は「手順と任せ方」で変えられます。いま 1 件を進めています（#31 は実装の段階）。',
    );
  });

  it('月の上限に達していて、ほかに言うことが無いときは、新しい課題を勧めない', () => {
    expect(plain(briefingOf([], ctx(), undefined, reached))).toBe(
      'おかえりなさい。今月の費用が上限に達しているので、分身は次の段階へ進めません。上限は「手順と任せ方」で変えられます。',
    );
  });

  it('番号は、押すとそのチケットを開ける参照にする', () => {
    const segments = briefingOf(
      [owner(3), closedToday(15)],
      ctx({ headlines: { 3: '確認' } }),
      head(owner(3)),
    );
    expect(segments.filter((s) => 'ref' in s)).toEqual([
      { ref: '#3', id: 'me/app#3' },
      { ref: '#15', id: 'me/app#15' },
    ]);
  });

  it('同じ番号が別の repo にもあるときは、repo の名前を添える', () => {
    const other = closedToday(15, { id: 'me/web#15', repo: 'me/web' });
    const segments = briefingOf(
      [closedToday(15), other, owner(3)],
      ctx(),
      head(owner(3)),
    );
    expect(segments.filter((s) => 'ref' in s)).toEqual([
      { ref: '#3', id: 'me/app#3' },
      { ref: 'app#15', id: 'me/app#15' },
      { ref: 'web#15', id: 'me/web#15' },
    ]);
  });

  it('内部の言葉（段階の id、ラベルの名前）を出さない', () => {
    const tickets = [
      t(31, 'implementation', { labels: ['twin:stage/implementation'] }),
      owner(3, { labels: ['twin:needs-human'] }),
      closedToday(15),
    ];
    const text = say(tickets, ctx({ running: ['me/app#31'] }));
    expect(text).not.toMatch(/implementation|twin:|needs|stage\//);
  });
});

describe('briefingOf: 閉じた PR の相談', () => {
  it('先頭の相談が閉じた PR のときは、マージの見出しでなく事実を言う', () => {
    const tk = owner(13);
    const c: ListContext = {
      ...ctx({ headlines: { 13: 'PR #14 をマージしてよいか' } }),
      closedPrOf: () => 14,
    };
    const text = say([tk], c, head(tk));
    expect(text).toContain('PR #14 は閉じられています');
    expect(text).not.toContain('マージしてよいか');
  });
});

describe('一覧にない実行もホームで数える', () => {
  it('リポジトリがゼロで順番待ちだけ残った', () => {
    const c = ctx({ queued: ['other/lib#7'] });
    expect(plain(briefingOf([], c, undefined))).toContain(
      'いま 1 件が順番を待っています（一覧にない実行が 1 件）。',
    );
    expect(countsOf([], c).active).toBe(1);
  });
  it('一方のリポジトリを外しても実行中と順番待ちの合計を言う', () => {
    const tickets = [t(31, 'implementation')];
    const c = ctx({ running: ['other/lib#31'], queued: ['me/app#31'] });
    expect(plain(briefingOf(tickets, c, undefined))).toContain(
      'いま 2 件を進めています（app#31 は順番待ち、一覧にない実行が 1 件）。',
    );
    expect(countsOf(tickets, c).active).toBe(2);
  });
  it('実行中に Issue が閉じられても、件数と内訳をそろえる', () => {
    const tickets = [
      t(31, 'implementation', { state: 'closed', closedAt: hoursAgo(0) }),
      t(32, 'implementation'),
    ];
    const c = ctx({ running: ['me/app#31', 'me/app#32'] });
    expect(plain(briefingOf(tickets, c, undefined))).toContain(
      'いま 2 件を進めています（#31 は Issue が閉じています、#32 は実装の段階）。',
    );
    expect(countsOf(tickets, c).active).toBe(2);
  });
});
