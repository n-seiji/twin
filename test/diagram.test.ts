import { describe, expect, it } from 'vitest';
import {
  WAITING_LEAD,
  buildDiagram,
  type Diagram,
  type Row,
} from '../src/renderer/diagram';
import { DEFAULT_ROUTES } from '../src/core/domain';
import { buildProcedure } from '../src/renderer/procedure';
import type { Stage, Ticket, TicketAsk, TicketKind } from '../src/shared/types';

const NOW = Date.parse('2026-12-01T01:00:00Z');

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
  updatedAt: '2026-12-01T00:00:00Z',
  ...over,
});

const build = (
  tickets: Ticket[],
  opts: {
    running?: string;
    queued?: string;
    ask?: (t: Ticket) => TicketAsk | undefined;
    ci?: string;
    ciKind?: 'ci' | 'mergeable';
    groupBy?: 'kind' | 'priority';
    /** 相談のコメントを読めたチケットの、いまの相談の id */
    escalationId?: (t: Ticket) => number | undefined;
  } = {},
): Diagram =>
  buildDiagram(tickets, {
    groupBy: opts.groupBy,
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
    autoWaiting: new Map(
      opts.ci ? [[opts.ci, opts.ciKind ?? ('ci' as const)]] : [],
    ),
    now: NOW,
  });

const rowOf = (d: Diagram, n: number): Row =>
  d.groups.flatMap((g) => g.rows).find((r) => r.ticket.number === n)!;
const marks = (r: Row) => r.cells.map((c) => c.mark ?? '-');

describe('buildDiagram: 駅と種類の組', () => {
  it('駅は、出すチケットの手順の和を、段階の順に並べる', () => {
    const d = build([
      t(1, 'problem', { kind: 'bug', route: DEFAULT_ROUTES.bug }),
      t(2, 'report', {
        kind: 'investigation',
        route: ['problem', 'report', 'done'],
      }),
    ]);
    expect(d.stations).toEqual([
      'problem',
      'implementation',
      'review',
      'report',
      'done',
    ]);
  });

  it('種類ごとに組にして、機能、バグ、記載の修正、調査の順に並べる。空の組は出さない', () => {
    const d = build([
      t(1, 'problem', {
        kind: 'investigation',
        route: DEFAULT_ROUTES.investigation,
      }),
      t(2, 'problem', { kind: 'feature' }),
      t(3, 'problem', { kind: 'docs', route: DEFAULT_ROUTES.docs }),
    ]);
    expect(d.groups.map((g) => g.title)).toEqual([
      '機能',
      '記載の修正',
      '調査',
    ]);
  });

  it('種類が決まっていないチケットも、消えずに「振り分け前」の組に出す', () => {
    const d = build([t(1, 'problem', { kind: undefined })]);
    expect(d.groups.map((g) => g.title)).toEqual(['振り分け前']);
    expect(d.groups[0]!.rows).toHaveLength(1);
  });

  it('組の中は、終わっていないものが先で、あとは repo と番号の順（更新で行が跳ばない）', () => {
    const d = build([
      t(5, 'done'),
      t(3, 'problem'),
      t(2, 'problem', { repo: 'a/z', id: 'a/z#2' }),
      t(1, 'problem', { updatedAt: '2026-12-02T00:00:00Z' }),
    ]);
    expect(d.groups[0]!.rows.map((r) => r.ticket.id)).toEqual([
      'a/z#2',
      'me/app#1',
      'me/app#3',
      'me/app#5',
    ]);
  });

  it('番号は repo#n で出す', () => {
    expect(rowOf(build([t(42, 'problem')]), 42).label).toBe('app#42');
  });
});

describe('buildDiagram: 行の印', () => {
  it('通った駅は済み、いまの駅は動いている印、これからの駅は中空', () => {
    const d = build([t(1, 'implementation')], { running: 'me/app#1' });
    expect(marks(rowOf(d, 1))).toEqual([
      'passed',
      'passed',
      'passed',
      'working',
      'todo',
      'todo',
      'todo',
    ]);
    expect(rowOf(d, 1).state).toBe('running');
  });

  it('実行中でも判断待ちでもない、いまの駅は止まっている印（動いている印にしない）', () => {
    const r = rowOf(build([t(1, 'review')]), 1);
    expect(r.state).toBe('paused');
    expect(r.cells.find((c) => c.stage === 'review')!.mark).toBe('paused');
  });

  it('判断待ちは、分身が進められないなら四角（判断）、マージと許可なら二本線（関所）', () => {
    const ask = (reason: string) => () => ({ headline: 'どうする', reason });
    const w = (reason?: string) =>
      rowOf(
        build([t(1, 'review', { needsHuman: true })], {
          ask: reason ? ask(reason) : undefined,
        }),
        1,
      );
    expect(w('agent').state).toBe('judgement');
    expect(w('merge').state).toBe('gate');
    expect(w('merge_head').state).toBe('gate');
    expect(w('external_send').state).toBe('gate');
    expect(w('open_pr').state).toBe('gate');
    expect(w('merge_blocked').state).toBe('judgement');
    expect(w('merge').cells.find((c) => c.stage === 'review')!.mark).toBe(
      'gate',
    );
  });

  it('相談をまだ読めていない判断待ちは、四角にする（進められない側）', () => {
    const r = rowOf(build([t(1, 'review', { needsHuman: true })]), 1);
    expect(r.state).toBe('judgement');
  });

  it('順番待ちのチケットは、動いている印にも判断待ちにもしない（返答は送り済み）。止まっている印で、順番を待っていると言う', () => {
    const d = build([t(1, 'review', { needsHuman: true })], {
      queued: 'me/app#1',
    });
    const r = rowOf(d, 1);
    expect(r.state).toBe('queued');
    expect(r.cells.find((c) => c.stage === 'review')!.mark).toBe('paused');
    expect(r.note).toBe('順番を待っています');
    expect(r.lead).toBeUndefined();
  });

  it('答えを投稿済みの返答待ちは、判断待ちにしない。2 行目は「返事済み・止まっています」と言う', () => {
    const d = build([
      t(1, 'review', { needsHuman: true, answeredConsultation: 10 }),
    ]);
    expect(rowOf(d, 1).state).toBe('paused');
    expect(rowOf(d, 1).note).toBe('返事済み・止まっています');
  });

  it('いまの相談が、答えた相談と違えば（別の場所で出た相談）、判断待ちのままにする', () => {
    const d = build(
      [t(1, 'review', { needsHuman: true, answeredConsultation: 10 })],
      { escalationId: () => 11 },
    );
    expect(rowOf(d, 1).state).not.toBe('paused');
    expect(rowOf(d, 1).lead).toBe(WAITING_LEAD);
  });

  it('実行中のチケットは、要判断のラベルが残っていても判断待ちにしない', () => {
    const r = rowOf(
      build([t(1, 'review', { needsHuman: true })], { running: 'me/app#1' }),
      1,
    );
    expect(r.state).toBe('running');
  });

  it('完了したチケットは、手順のすべてが済みで、行を灰にする側に分ける', () => {
    const r = rowOf(build([t(1, 'done')]), 1);
    expect(r.state).toBe('finished');
    expect(marks(r)).toEqual(Array(7).fill('passed'));
  });

  it('完了前に閉じたものは、いまの段階までを済みにして、あとは中空のまま', () => {
    const r = rowOf(build([t(1, 'review', { state: 'closed' })]), 1);
    expect(r.state).toBe('finished');
    expect(marks(r)).toEqual([
      'passed',
      'passed',
      'passed',
      'passed',
      'passed',
      'todo',
      'todo',
    ]);
  });

  it('手順に無い駅は印を付けず、手順の途中なら線だけ通す', () => {
    const d = build([
      t(1, 'problem'),
      t(2, 'problem', { kind: 'bug', route: DEFAULT_ROUTES.bug }),
    ]);
    const bug = rowOf(d, 2);
    expect(marks(bug)).toEqual([
      'paused',
      '-',
      '-',
      'todo',
      'todo',
      'todo',
      'todo',
    ]);
    const cells = bug.cells;
    // 解決策と選択は手順に無いが、課題と実装のあいだなので線を通す
    expect(cells[1]!.line).toBe(true);
    expect(cells[2]!.line).toBe(true);
    // 飛ばす駅には印を付けない。「まだ着いていない駅」の印（todo、中空の丸）とは別に読めるようにする
    expect(cells[1]!.mark).toBeUndefined();
    expect(cells[2]!.mark).toBeUndefined();
    expect(cells[3]!.mark).toBe('todo');
  });

  it('飛ばす駅は、手順の画面の「通らない駅」（through）と同じ駅になる', () => {
    for (const kind of ['bug', 'docs', 'investigation'] as const) {
      const row = rowOf(
        build([t(1, 'problem', { kind, route: DEFAULT_ROUTES[kind] })]),
        1,
      );
      const [block] = buildProcedure([
        { repo: 'me/app', routes: DEFAULT_ROUTES },
      ]).repos;
      if (!block || !('lines' in block)) throw new Error('lines expected');
      const line = block.lines.find((l) => l.kind === kind)!;
      // 手順の画面は、手順に載る駅すべてを列にするので、ダイヤの列（このチケットだけ）に出る駅どうしで比べる
      const stations = row.cells.map((c) => c.stage);
      expect(row.cells.filter((c) => c.line).map((c) => c.stage)).toEqual(
        line.cells
          .filter((c) => c.through && stations.includes(c.stage))
          .map((c) => c.stage),
      );
    }
  });

  it('いまの段階が手順に無いときも、その駅にいまの印を付け、前を済み、後を中空にする', () => {
    const r = rowOf(
      build([
        t(1, 'solutions', {
          route: ['problem', 'implementation', 'review', 'report', 'done'],
        }),
      ]),
      1,
    );
    expect(r.cells.find((c) => c.stage === 'problem')!.mark).toBe('passed');
    expect(r.cells.find((c) => c.stage === 'solutions')!.mark).toBe('paused');
    expect(r.cells.find((c) => c.stage === 'implementation')!.mark).toBe(
      'todo',
    );
  });

  it('手順の外のいまの駅の列も出す（他に誰も使っていなくても）', () => {
    const d = build([
      t(1, 'solutions', { kind: 'bug', route: DEFAULT_ROUTES.bug }),
    ]);
    expect(d.stations).toContain('solutions');
    expect(marks(rowOf(d, 1))[d.stations.indexOf('solutions')]).toBe('paused');
  });

  it('完了したチケットは、手順に無い駅の列を足さない', () => {
    const d = build([
      t(1, 'done', { kind: 'docs', route: DEFAULT_ROUTES.docs }),
    ]);
    expect(d.stations).toEqual(['implementation', 'review', 'report', 'done']);
  });

  it('線の端: 手順の最初の駅の左と、最後の駅の右には線を引かない', () => {
    const r = rowOf(build([t(1, 'review')]), 1);
    const on = r.cells.filter((c) => c.mark);
    expect(on[0]!.first).toBe(true);
    expect(on.at(-1)!.last).toBe(true);
    expect(on[1]!.first).toBe(false);
  });
});

describe('buildDiagram: 2 行目', () => {
  const rows = (tk: Ticket, opts = {}) => rowOf(build([tk], opts), tk.number);

  it('判断待ちは「あなたの返事待ち」に、聞かれていることを添える', () => {
    const r = rows(t(1, 'review', { needsHuman: true }), {
      ask: () => ({ headline: 'main にマージしてよいか', reason: 'merge' }),
    });
    expect(r.lead).toBe(WAITING_LEAD);
    expect(r.note).toBe('main にマージしてよいか');
  });

  it('見出しがまだ無いときは、相談の種類の名前を添える', () => {
    const r = rows(t(1, 'review', { needsHuman: true }), {
      ask: () => ({ headline: '', reason: 'merge' }),
    });
    expect(r.note).toBe('マージの確認');
  });

  it('相談の中身がまだ読めていないあいだは、種類の名前を出さない', () => {
    const r = rows(t(1, 'review', { needsHuman: true }));
    expect(r.lead).toBe(WAITING_LEAD);
    expect(r.note).toBe('');
  });

  it('実行中の文は画面が実行の記録から出すので、ここでは空にする', () => {
    const r = rows(t(1, 'review'), { running: 'me/app#1' });
    expect(r.lead).toBeUndefined();
    expect(r.note).toBe('');
  });

  it('止まっているときは、段階と時間を言い、CI 待ちならそう言う', () => {
    expect(rows(t(1, 'review')).note).toBe(
      'レビューで止まっています・1 時間前',
    );
    expect(rows(t(1, 'review'), { ci: 'me/app#1' }).note).toBe('CI の結果待ち');
    expect(
      rows(t(1, 'review'), { ci: 'me/app#1', ciKind: 'mergeable' }).note,
    ).toBe('マージできるかの判定待ち');
  });

  it('終わったものは、結果と時間を言う', () => {
    expect(rows(t(1, 'done')).note).toBe('完了・1 時間前');
    expect(rows(t(1, 'review', { state: 'closed' })).note).toBe(
      'Issue を閉じました・1 時間前',
    );
  });
});

describe('buildDiagram: 種類の型', () => {
  it('どの種類の組にも、その種類の本当の手順でチケットを置く', () => {
    const kinds: TicketKind[] = ['feature', 'bug', 'docs', 'investigation'];
    const d = build(
      kinds.map((kind, i) =>
        t(i + 1, 'problem', { kind, route: DEFAULT_ROUTES[kind] }),
      ),
    );
    expect(d.groups).toHaveLength(4);
  });
});

const prio = (urgent: boolean, important: boolean) => ({
  urgent,
  important,
  reason: '',
  by: 'owner' as const,
  at: '2026-12-01T00:00:00Z',
});

describe('buildDiagram: 組の key', () => {
  it('種類の組は kind:<id> で、種類が無い組は kind:untriaged', () => {
    const d = build([
      t(1, 'problem', { kind: 'bug', route: DEFAULT_ROUTES.bug }),
      t(2, 'problem', { kind: undefined }),
    ]);
    expect(d.groupBy).toBe('kind');
    expect(d.groups.map((g) => g.key)).toEqual(['kind:bug', 'kind:untriaged']);
  });
});

describe('buildDiagram: 優先度で組にする', () => {
  const tickets = [
    t(1, 'problem', { kind: 'bug', route: DEFAULT_ROUTES.bug }),
    t(2, 'problem', { priority: prio(true, false) }),
    t(3, 'problem', { priority: prio(true, true) }),
    t(4, 'problem', { priority: prio(false, true) }),
    t(5, 'problem', { priority: prio(false, false), kind: undefined }),
    t(6, 'problem', { priority: prio(true, true), kind: 'docs' }),
  ];

  it('急ぎ・大事、大事、急ぎ、どちらでもない、未設定の順で、種類は見ない', () => {
    const d = build(tickets, { groupBy: 'priority' });
    expect(d.groupBy).toBe('priority');
    expect(d.groups.map((g) => g.title)).toEqual([
      '急ぎ・大事',
      '大事',
      '急ぎ',
      'どちらでもない',
      '未設定',
    ]);
    // 違う種類のチケットが同じ組に入り、組の中は終わっていない順・repo・番号の順
    expect(d.groups[0]!.rows.map((r) => r.ticket.number)).toEqual([3, 6]);
  });

  it('終わったものは、優先度があっても最後の「終わったもの」にまとめる', () => {
    const d = build(
      [
        t(1, 'problem'),
        t(2, 'done', { priority: prio(true, true) }),
        t(3, 'problem', { state: 'closed', priority: prio(false, true) }),
      ],
      { groupBy: 'priority' },
    );
    expect(d.groups.map((g) => g.key)).toEqual(['prio:unset', 'prio:finished']);
    expect(d.groups[1]!.title).toBe('終わったもの');
    expect(d.groups[1]!.rows.map((r) => r.ticket.number)).toEqual([2, 3]);
  });

  it('空の組は出さない', () => {
    const d = build([tickets[2]!], { groupBy: 'priority' });
    expect(d.groups.map((g) => g.key)).toEqual(['prio:both']);
  });
});
