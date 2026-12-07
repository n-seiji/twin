import { describe, expect, it } from 'vitest';
import { applyInOrder, summarizeApply } from '../src/renderer/bundle-apply';
import type { RunState, Ticket } from '../src/shared/types';

const t = (n: number) => ({ id: `me/app#${n}`, number: n }) as Ticket;

const idle: RunState = {};

function harness(failOn?: number, runStatus?: RunState) {
  const log: string[] = [];
  const items = [1, 2, 3].map((n) => ({
    ticket: t(n),
    send: async (): Promise<RunState> => {
      log.push(`send ${n}`);
      if (n === failOn) throw new Error('実行中です');
      return { running: `me/app#${n}` };
    },
  }));
  const waitIdle = async (): Promise<RunState> => {
    log.push('wait');
    return runStatus ?? idle;
  };
  return { log, items, waitIdle };
}

describe('applyInOrder', () => {
  it('1 件ずつ送り、実行が終わるのを待ってから次を送る', async () => {
    const h = harness();
    const p = await applyInOrder(h.items, h.waitIdle, () => {});
    expect(h.log).toEqual([
      'send 1',
      'wait',
      'send 2',
      'wait',
      'send 3',
      'wait',
    ]);
    expect(p.map((i) => i.state)).toEqual(['done', 'done', 'done']);
  });

  it('1 件でも送れなければそこで止め、残りは送らない', async () => {
    const h = harness(2);
    const p = await applyInOrder(h.items, h.waitIdle, () => {});
    expect(h.log).toEqual(['send 1', 'wait', 'send 2']);
    expect(p.map((i) => i.state)).toEqual(['done', 'failed', 'untried']);
    expect(p[1]!.note).toBe('実行中です');
  });

  it('送ったあとの実行が失敗で終わったら、そこで止める', async () => {
    const h = harness(undefined, {
      lastStatus: { ticket: 'me/app#1', status: 'failed' },
    });
    const p = await applyInOrder(h.items, h.waitIdle, () => {});
    expect(h.log).toEqual(['send 1', 'wait']);
    expect(p.map((i) => i.state)).toEqual(['failed', 'untried', 'untried']);
  });

  it('進み具合を、変わるたびに知らせる', async () => {
    const h = harness();
    const seen: string[] = [];
    await applyInOrder(h.items, h.waitIdle, (p) =>
      seen.push(p.map((i) => i.state[0]).join('')),
    );
    expect(seen[0]).toBe('rww');
    expect(seen.at(-1)).toBe('ddd');
  });
});

describe('summarizeApply', () => {
  it('済み、失敗、まだ答えていないものを、番号と言葉で分ける', async () => {
    const h = harness(2);
    const p = await applyInOrder(h.items, h.waitIdle, () => {});
    expect(summarizeApply(p)).toEqual([
      '答えた: #1',
      '答えられなかった: #2（実行中です）',
      'まだ答えていない（相談に残っています）: #3',
    ]);
  });
});
