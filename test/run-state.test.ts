import { describe, expect, it } from 'vitest';
import { activeTickets, startedBetween } from '../src/renderer/run-state';
import type { RunState, Ticket } from '../src/shared/types';

const t = (n: number) => ({ id: `me/app#${n}`, number: n }) as Ticket;

describe('activeTickets（画面に並べる、動いているものと順番待ち）', () => {
  it('動いているものを先に、順番待ちは順番の並びのまま、あとに並べる', () => {
    const s: RunState = {
      active: [
        { ticket: 'me/app#4', phase: 'queued' },
        { ticket: 'me/app#2', phase: 'running' },
        { ticket: 'me/app#5', phase: 'queued' },
        { ticket: 'me/app#1', phase: 'running' },
      ],
      last: {},
    };
    const rows = activeTickets([t(1), t(2), t(4), t(5), t(9)], s);
    expect(rows.map((r) => [r.ticket?.number, r.phase])).toEqual([
      [2, 'running'],
      [1, 'running'],
      [4, 'queued'],
      [5, 'queued'],
    ]);
  });

  it('一覧に無い実行も ID を残し、一覧に戻れば通常の行だけになる', () => {
    const s: RunState = {
      active: [{ ticket: 'me/app#7', phase: 'running' }],
      last: {},
    };
    expect(activeTickets([], s)).toEqual([
      { id: 'me/app#7', phase: 'running', ticket: undefined },
    ]);
    expect(activeTickets([t(1), t(7)], s).map((r) => r.ticket)).toEqual([t(7)]);
  });
});

describe('startedBetween（前の失敗の文を消す対象）', () => {
  it('終了や順番待ちからの移行で警告は消さず、新しい開始と順番待ちだけを返す', () => {
    const prev: RunState = {
      active: [
        { ticket: 'me/app#1', phase: 'running' },
        { ticket: 'me/app#2', phase: 'queued' },
      ],
      last: {},
    };
    const next: RunState = {
      active: [
        { ticket: 'me/app#2', phase: 'running' },
        { ticket: 'me/app#3', phase: 'running' },
        { ticket: 'me/app#4', phase: 'queued' },
      ],
      last: {},
    };
    expect(startedBetween(prev, next).sort()).toEqual(['me/app#3', 'me/app#4']);
  });
});
