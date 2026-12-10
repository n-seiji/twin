import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TwinHome } from '../src/core/home';
import {
  TICKET_PRIORITY_FILE,
  attachPriorities,
  recordOwnerPriority,
  recordTwinPriority,
  storedPriorities,
} from '../src/core/ticket-priority';
import {
  EMPTY_MEMORY,
  buildQueue,
  deferConsultation,
} from '../src/renderer/consultation-queue';
import {
  byPriority,
  flipPriority,
  groupByQuadrant,
  priorityRank,
  quadrantLabel,
  quadrantOf,
  withPriority,
} from '../src/shared/priority';
import type { Ticket } from '../src/shared/types';

const home = () => {
  const h = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-pri-')));
  h.ensure();
  return h;
};
const p = (urgent: boolean, important: boolean) => ({
  urgent,
  important,
  reason: 'r',
  by: 'twin' as const,
  at: '2026-01-01T00:00:00Z',
});

describe('並べ方（純粋な関数）', () => {
  it('急ぎ・大事 → 大事 → 急ぎ → どちらでもない → 未設定', () => {
    const items = [
      { id: 'unset' },
      { id: 'neither', priority: p(false, false) },
      { id: 'urgent', priority: p(true, false) },
      { id: 'important', priority: p(false, true) },
      { id: 'both', priority: p(true, true) },
    ];
    expect(items.toSorted(byPriority).map((i) => i.id)).toEqual([
      'both',
      'important',
      'urgent',
      'neither',
      'unset',
    ]);
  });

  it('同じ順位は元の順のまま', () => {
    const items = ['a', 'b', 'c'].map((id) => ({
      id,
      priority: p(true, true),
    }));
    expect(items.toSorted(byPriority).map((i) => i.id)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('象限と順位', () => {
    expect(quadrantOf(p(true, false))).toBe('urgent');
    expect(priorityRank(undefined)).toBeGreaterThan(
      priorityRank(p(false, false)),
    );
  });
});

describe('4 象限への分け', () => {
  it('象限ごとに分け、付いていないものは未設定。欄の中は渡された順', () => {
    const t = (id: string, priority?: ReturnType<typeof p>) => ({
      id,
      priority,
    });
    const g = groupByQuadrant([
      t('a', p(true, false)),
      t('b'),
      t('c', p(true, false)),
      t('d', p(false, true)),
      t('e', p(true, true)),
      t('f', p(false, false)),
    ]);
    expect(g.urgent.map((x) => x.id)).toEqual(['a', 'c']);
    expect(g.unset.map((x) => x.id)).toEqual(['b']);
    expect(g.important.map((x) => x.id)).toEqual(['d']);
    expect(g.both.map((x) => x.id)).toEqual(['e']);
    expect(g.neither.map((x) => x.id)).toEqual(['f']);
  });

  it('呼び名', () => {
    expect(quadrantLabel(p(true, true))).toBe('急ぎ・大事');
    expect(quadrantLabel(undefined)).toBe('未設定');
  });
});

describe('state/ticket-priority.jsonl', () => {
  it('チケットごとに最新の 1 行が勝つ。壊れた行は捨てる', () => {
    const h = home();
    recordTwinPriority(h, 'me/app#1', {
      urgent: true,
      important: true,
      reason: '期限あり',
    });
    h.appendJsonl(TICKET_PRIORITY_FILE, { ticket: 'me/app#1', urgent: 'yes' });
    h.appendJsonl(TICKET_PRIORITY_FILE, 'garbage');
    expect(storedPriorities(h)['me/app#1']).toMatchObject({
      urgent: true,
      important: true,
      reason: '期限あり',
      by: 'twin',
    });
  });

  it('本人が付けたら、そのあとの分身の判断は書き込まれない', () => {
    const h = home();
    recordOwnerPriority(h, 'me/app#1', { urgent: false, important: true });
    const written = recordTwinPriority(h, 'me/app#1', {
      urgent: true,
      important: false,
      reason: 'x',
    });
    expect(written).toBe(false);
    expect(storedPriorities(h)['me/app#1']).toMatchObject({
      urgent: false,
      important: true,
      by: 'owner',
    });
  });

  it('本人は分身の判断も、自分の前の判断も上書きできる', () => {
    const h = home();
    recordTwinPriority(h, 'me/app#1', {
      urgent: true,
      important: true,
      reason: 'r',
    });
    recordOwnerPriority(h, 'me/app#1', { urgent: false, important: false });
    recordOwnerPriority(h, 'me/app#1', { urgent: true, important: false });
    expect(storedPriorities(h)['me/app#1']).toMatchObject({
      urgent: true,
      important: false,
      by: 'owner',
    });
  });

  it('チケットに付ける', () => {
    const h = home();
    recordOwnerPriority(h, 'me/app#1', { urgent: true, important: true });
    const out = attachPriorities(h, [
      { id: 'me/app#1' },
      { id: 'me/app#2' },
    ] as Ticket[]);
    expect(out[0]?.priority?.by).toBe('owner');
    expect(out[1]?.priority).toBeUndefined();
  });
});

describe('ホームの相談の並び', () => {
  const entry = (n: number, priority?: ReturnType<typeof p>) => ({
    ticket: {
      id: `me/app#${n}`,
      number: n,
      kind: 'feature',
      updatedAt: `2026-01-0${n}T00:00:00Z`,
      priority,
    } as Ticket,
    ask: { reason: 'agent' },
  });

  it('優先度の高い相談が先。同じなら、これまでの並び（待たせた時間）のまま', () => {
    const q = buildQueue(
      [
        entry(1),
        entry(2, p(false, false)),
        entry(3, p(true, true)),
        entry(4, p(true, true)),
      ],
      EMPTY_MEMORY,
    );
    expect(q.map((c) => c.id)).toEqual([
      'me/app#3',
      'me/app#4',
      'me/app#2',
      'me/app#1',
    ]);
  });

  it('あとでにしたものは、優先度にかかわらず後ろ', () => {
    const e = [entry(1, p(true, true)), entry(2)];
    const q = buildQueue(
      e,
      deferConsultation(EMPTY_MEMORY, { tickets: [e[0]!.ticket] }),
    );
    expect(q[0]?.id).toBe('me/app#2');
  });
});

describe('切り替えの状態（純粋な関数）', () => {
  it('押した方だけ反転し、もう一方はそのまま', () => {
    expect(flipPriority({ urgent: false, important: false }, 'urgent')).toEqual(
      { urgent: true, important: false },
    );
    expect(
      flipPriority({ urgent: true, important: true }, 'important'),
    ).toEqual({ urgent: true, important: false });
  });

  it('急ぎのあとに大事を押しても、急ぎは戻らない（返ってきた値から続ける）', () => {
    const afterUrgent = flipPriority(
      { urgent: false, important: false },
      'urgent',
    );
    expect(flipPriority(afterUrgent, 'important')).toEqual({
      urgent: true,
      important: true,
    });
  });

  it('記録した優先度を、一覧の該当チケットだけに当てる（元の配列は変えない）', () => {
    const list = [{ id: 'a' }, { id: 'b', priority: p(false, false) }];
    const saved = { ...p(true, true), by: 'owner' as const };
    const out = withPriority(list, 'b', saved);
    expect(out[1]?.priority).toBe(saved);
    expect(out[0]).toBe(list[0]);
    expect(list[1]?.priority).toEqual(p(false, false));
  });
});

describe('ホームの相談が先に来た理由（優先度）', () => {
  const entry = (n: number, priority?: ReturnType<typeof p>) => ({
    ticket: {
      id: `me/app#${n}`,
      number: n,
      kind: 'feature',
      updatedAt: `2026-01-0${n}T00:00:00Z`,
      priority,
    } as Ticket,
    ask: { reason: 'agent' },
  });
  const whys = (e: ReturnType<typeof entry>[]) =>
    buildQueue(e, EMPTY_MEMORY).map((c) => c.why);

  it('優先度が先頭に置いたときは、その優先度を言う', () => {
    expect(whys([entry(1), entry(2, p(true, true))])[0]).toBe(
      '急ぎで大事なものです',
    );
    expect(whys([entry(1), entry(2, p(false, true))])[0]).toBe(
      '大事なものです',
    );
    expect(whys([entry(1), entry(2, p(true, false))])[0]).toBe(
      '急ぎのものです',
    );
  });

  it('優先度が同じなら、優先度は理由にしない', () => {
    const w = whys([entry(1, p(true, true)), entry(2, p(true, true))]);
    expect(w[0]).not.toContain('急ぎ');
  });
});
