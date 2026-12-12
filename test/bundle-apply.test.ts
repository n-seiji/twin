import { describe, expect, it } from 'vitest';
import {
  SkipSend,
  applyInOrder,
  summarizeApply,
  waitForRun,
  type ApplyDeps,
  type RunOutcome,
} from '../src/renderer/bundle-apply';
import type { RunState, Ticket } from '../src/shared/types';

const t = (n: number) => ({ id: `me/app#${n}`, number: n }) as Ticket;

interface Opts {
  failOn?: number;
  skipOn?: number;
  /** n 番の答えのあとの実行の終わり方 */
  outcome?: (n: number) => RunOutcome;
  /** 送った時点で、ほかに動いているチケット（そのチケットの実行が動いていても、送ることは妨げない） */
  alsoRunning?: string;
}

function harness(o: Opts = {}) {
  const log: string[] = [];
  const items = [1, 2, 3].map((n) => ({
    ticket: t(n),
    send: async (): Promise<RunState> => {
      log.push(`send ${n}`);
      if (n === o.failOn) throw new Error('実行中です');
      if (n === o.skipOn) throw new SkipSend('相談が新しくなっています');
      return {
        active: [
          ...(o.alsoRunning
            ? [{ ticket: o.alsoRunning, phase: 'running' as const }]
            : []),
          { ticket: `me/app#${n}`, phase: 'queued' },
        ],
        last: {},
      };
    },
  }));
  const deps: ApplyDeps = {
    waitRun: async (id) => {
      log.push(`wait ${id}`);
      const n = Number(id.split('#')[1]);
      return (
        o.outcome?.(n) ?? {
          kind: 'finished',
          status: 'done',
        }
      );
    },
  };
  return { log, items, deps };
}

describe('applyInOrder', () => {
  it('1 件ずつ送り、そのチケットの実行が終わるのを待ってから次を送る', async () => {
    const h = harness();
    const p = await applyInOrder(h.items, h.deps, () => {});
    expect(h.log).toEqual([
      'send 1',
      'wait me/app#1',
      'send 2',
      'wait me/app#2',
      'send 3',
      'wait me/app#3',
    ]);
    expect(p.map((i) => i.state)).toEqual(['done', 'done', 'done']);
  });

  it('1 件でも送れなければそこで止め、残りは送らない', async () => {
    const h = harness({ failOn: 2 });
    const p = await applyInOrder(h.items, h.deps, () => {});
    expect(h.log).toEqual(['send 1', 'wait me/app#1', 'send 2']);
    expect(p.map((i) => i.state)).toEqual(['done', 'failed', 'untried']);
    expect(p[1]!.note).toBe('実行中です');
  });

  it('送る直前の確かめで送らなかったものは、skipped にして、次に進む', async () => {
    const h = harness({ skipOn: 2 });
    const p = await applyInOrder(h.items, h.deps, () => {});
    expect(p.map((i) => i.state)).toEqual(['done', 'skipped', 'done']);
    expect(p[1]!.note).toBe('相談が新しくなっています');
    expect(h.log).toEqual([
      'send 1',
      'wait me/app#1',
      'send 2',
      'send 3',
      'wait me/app#3',
    ]);
  });

  it('送ったあとの、そのチケットの実行が失敗で終わったら、そこで止める', async () => {
    const h = harness({
      outcome: () => ({ kind: 'finished', status: 'failed' }),
    });
    const p = await applyInOrder(h.items, h.deps, () => {});
    expect(h.log).toEqual(['send 1', 'wait me/app#1']);
    expect(p.map((i) => i.state)).toEqual(['failed', 'untried', 'untried']);
  });

  it('そのチケットの結果が分からないまま実行が終わったら、成功にせず、そこで止める', async () => {
    const h = harness({ outcome: () => ({ kind: 'finished' }) });
    const p = await applyInOrder(h.items, h.deps, () => {});
    expect(p.map((i) => i.state)).toEqual(['failed', 'untried', 'untried']);
  });

  it('別のチケットが動いていても、送るのを妨げない（待つのは、答えたそのチケットだけ）', async () => {
    const h = harness({ alsoRunning: 'me/app#99' });
    const p = await applyInOrder(h.items, h.deps, () => {});
    expect(h.log).toEqual([
      'send 1',
      'wait me/app#1',
      'send 2',
      'wait me/app#2',
      'send 3',
      'wait me/app#3',
    ]);
    expect(p.map((i) => i.state)).toEqual(['done', 'done', 'done']);
  });

  it('実行が上限の時間を超えたら、そこで止めて、まだ動いていると言う', async () => {
    const h = harness({ outcome: () => ({ kind: 'timeout' }) });
    const p = await applyInOrder(h.items, h.deps, () => {});
    expect(h.log).toEqual(['send 1', 'wait me/app#1']);
    expect(p.map((i) => i.state)).toEqual(['timeout', 'untried', 'untried']);
  });

  it('進み具合を、変わるたびに知らせる', async () => {
    const h = harness();
    const seen: string[] = [];
    await applyInOrder(h.items, h.deps, (p) =>
      seen.push(p.map((i) => i.state[0]).join('')),
    );
    expect(seen[0]).toBe('rww');
    expect(seen.at(-1)).toBe('ddd');
  });
});

describe('summarizeApply', () => {
  it('済み、失敗、まだ答えていないものを、番号と言葉で分ける', async () => {
    const h = harness({ failOn: 2 });
    const p = await applyInOrder(h.items, h.deps, () => {});
    expect(summarizeApply(p)).toEqual([
      '答えた: #1',
      '答えられなかった: #2（実行中です）',
      'まだ答えていない（相談に残っています）: #3',
    ]);
  });

  it('答えなかったもの、時間切れで止めたものも、言葉で分ける', async () => {
    const skipped = await applyInOrder(
      harness({ skipOn: 2 }).items,
      harness().deps,
      () => {},
    );
    expect(summarizeApply(skipped)).toContain(
      '答えなかった（相談に残っています）: #2（相談が新しくなっています）',
    );
    const h = harness({
      outcome: (n) =>
        n === 2 ? { kind: 'timeout' } : { kind: 'finished', status: 'done' },
    });
    const lines = summarizeApply(await applyInOrder(h.items, h.deps, () => {}));
    expect(lines[0]).toBe('答えた: #1');
    expect(lines[1]).toContain('#2 の実行が、時間内に終わりませんでした');
    expect(lines[1]).toContain('まだ動いています');
    expect(lines[2]).toBe('まだ答えていない（相談に残っています）: #3');
  });
});

describe('waitForRun', () => {
  const running = (...tickets: string[]): RunState => ({
    active: tickets.map((ticket) => ({ ticket, phase: 'running' as const })),
    last: {},
  });

  function clock(states: RunState[]) {
    let at = 0;
    let i = 0;
    const listeners = new Set<(s: RunState) => void>();
    return {
      listeners,
      deps: {
        subscribe: (l: (s: RunState) => void) => {
          listeners.add(l);
          return () => listeners.delete(l);
        },
        read: async () => states[Math.min(i++, states.length - 1)]!,
        sleep: async (ms: number) => {
          at += ms;
        },
        now: () => at,
        maxMs: 10_000,
        pollMs: 1_000,
      },
    };
  }

  it('そのチケットの実行が終わったら、そのチケットの結果を返す', async () => {
    const c = clock([
      running('me/app#1'),
      { active: [], last: { 'me/app#1': 'escalated' } },
    ]);
    expect(await waitForRun('me/app#1', c.deps)).toEqual({
      kind: 'finished',
      status: 'escalated',
    });
    expect(c.listeners.size).toBe(0);
  });

  it('ほかのチケットの結果は、そのチケットの結果にしない', async () => {
    const c = clock([{ active: [], last: { 'me/app#2': 'failed' } }]);
    expect(await waitForRun('me/app#1', c.deps)).toEqual({
      kind: 'finished',
      status: undefined,
    });
  });

  it('そのチケットが順番待ちのあいだも、動いているあいだも（ほかのチケットが動いていても）、終わったと見なさない', async () => {
    const c = clock([
      { active: [{ ticket: 'me/app#1', phase: 'queued' }], last: {} },
      running('me/app#1', 'me/app#2'),
      { active: [], last: { 'me/app#1': 'done' } },
    ]);
    expect(await waitForRun('me/app#1', c.deps)).toEqual({
      kind: 'finished',
      status: 'done',
    });
  });

  it('通知で終わりが分かれば、それを使う', async () => {
    const c = clock([running('me/app#1')]);
    const p = waitForRun('me/app#1', c.deps);
    for (const l of c.listeners)
      l({ active: [], last: { 'me/app#1': 'budget' } });
    expect(await p).toEqual({ kind: 'finished', status: 'budget' });
  });

  it('上限の時間を超えたら timeout', async () => {
    const c = clock([running('me/app#1')]);
    expect(await waitForRun('me/app#1', c.deps)).toEqual({ kind: 'timeout' });
    expect(c.listeners.size).toBe(0);
  });
});
