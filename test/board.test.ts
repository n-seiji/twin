import { describe, expect, it } from 'vitest';
import { DONE_CAP, boardColumns } from '../src/renderer/board';
import type { Stage, Ticket, TicketAsk } from '../src/shared/types';

const t = (n: number, stage: Stage, over: Partial<Ticket> = {}): Ticket => ({
  id: `me/app#${n}`,
  repo: 'me/app',
  number: n,
  title: `t${n}`,
  body: '',
  url: '',
  state: 'open',
  labels: [],
  stage,
  route: ['problem', 'done'],
  needsHuman: false,
  updatedAt: '2026-12-01T00:00:00Z',
  ...over,
});

const noAsk = (): TicketAsk | undefined => undefined;
const build = (tickets: Ticket[], running?: string, expandDone = false) =>
  boardColumns(tickets, running, noAsk, undefined, expandDone);
const column = (c: ReturnType<typeof build>, stage: Stage) =>
  c.columns.find((x) => x.stage === stage)!;
const numbers = (c: ReturnType<typeof build>, stage: Stage) =>
  column(c, stage).cards.map((x) => x.ticket.number);

describe('boardColumns', () => {
  it('段階の順に 7 列を、空の列も含めて返す', () => {
    expect(build([]).columns.map((c) => c.label)).toEqual([
      '課題',
      '解決策',
      '選択',
      '実装',
      'レビュー',
      '共有',
      '完了',
    ]);
  });

  it('どのチケットも、いまの段階の列に 1 度だけ出る（完了と閉じたものは完了の列）', () => {
    const tickets = [
      t(1, 'problem'),
      t(2, 'implementation', { needsHuman: true }),
      t(3, 'review'),
      t(4, 'done'),
      t(5, 'solutions', { state: 'closed' }),
      t(6, 'report', { needsHuman: true }),
    ];
    const c = build(tickets, 'me/app#3');
    expect(numbers(c, 'problem')).toEqual([1]);
    expect(numbers(c, 'implementation')).toEqual([2]);
    expect(numbers(c, 'review')).toEqual([3]);
    expect(numbers(c, 'report')).toEqual([6]);
    expect(numbers(c, 'solutions')).toEqual([]);
    expect(numbers(c, 'done').sort()).toEqual([4, 5]);
    expect(c.columns.flatMap((x) => x.cards).length).toBe(tickets.length);
  });

  it('列の中は判断待ち（古い順）、実行中、止まっているもの（新しい順）', () => {
    const c = build(
      [
        t(1, 'review', { updatedAt: '2026-12-02T00:00:00Z' }),
        t(2, 'review', { updatedAt: '2026-12-03T00:00:00Z' }),
        t(3, 'review', { needsHuman: true, updatedAt: '2026-12-05T00:00:00Z' }),
        t(4, 'review', { needsHuman: true, updatedAt: '2026-12-04T00:00:00Z' }),
        t(5, 'review', { updatedAt: '2026-12-01T00:00:00Z' }),
      ],
      'me/app#5',
    );
    expect(
      column(c, 'review').cards.map((x) => [x.ticket.number, x.state]),
    ).toEqual([
      [4, 'waiting'],
      [3, 'waiting'],
      [5, 'running'],
      [2, 'stopped'],
      [1, 'stopped'],
    ]);
  });

  it('実行中のチケットは、判断待ちのラベルが残っていても判断待ちに数えない', () => {
    const c = build([t(1, 'review', { needsHuman: true })], 'me/app#1');
    expect(column(c, 'review').cards[0]?.state).toBe('running');
    expect(c.summary).toEqual({ yours: 0, running: 1, stopped: 0 });
  });

  it('判断待ちには聞かれていること（読めていなければ題）、止まっているものには理由、終わったものには結果が付く', () => {
    const ask = (x: Ticket): TicketAsk | undefined =>
      x.number === 1 ? { headline: 'マージしてよいか' } : undefined;
    const c = boardColumns(
      [
        t(1, 'review', { needsHuman: true }),
        t(2, 'review', { needsHuman: true }),
        t(3, 'implementation'),
        t(4, 'implementation'),
        t(5, 'done', { state: 'closed' }),
      ],
      undefined,
      ask,
      'me/app#4',
    );
    expect(column(c, 'review').cards.map((x) => x.headline)).toEqual([
      'マージしてよいか',
      't2',
    ]);
    const stopped = column(c, 'implementation').cards;
    expect(stopped.find((x) => x.ticket.number === 4)?.note).toBe(
      'CI の結果待ち',
    );
    expect(stopped.find((x) => x.ticket.number === 3)?.note).toMatch(
      /^止まっています・/,
    );
    expect(column(c, 'done').cards[0]?.note).toMatch(/^Issue を閉じました・/);
  });

  it('完了の列は新しい順で上限まで。残りは件数だけ返し、開くと全部出す', () => {
    const many = Array.from({ length: DONE_CAP + 3 }, (_, i) =>
      t(i + 1, 'done', {
        updatedAt: `2026-12-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
      }),
    );
    const closed = build(many);
    expect(numbers(closed, 'done')).toEqual(
      many
        .slice(3)
        .reverse()
        .map((x) => x.number),
    );
    expect(column(closed, 'done').over).toBe(3);
    const open = build(many, undefined, true);
    expect(numbers(open, 'done')).toHaveLength(DONE_CAP + 3);
  });

  it('上の件数は、あなたの番、実行中、止まっているものだけを数える', () => {
    const c = build(
      [
        t(1, 'review', { needsHuman: true }),
        t(2, 'implementation'),
        t(3, 'implementation'),
        t(4, 'done'),
      ],
      'me/app#2',
    );
    expect(c.summary).toEqual({ yours: 1, running: 1, stopped: 1 });
  });
});
