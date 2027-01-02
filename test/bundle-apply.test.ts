import { describe, expect, it } from 'vitest';
import {
  SkipSend,
  applyInOrder,
  summarizeApply,
  type ApplyItem,
} from '../src/renderer/bundle-apply';
import { CORE_STOPPED, type Ticket } from '../src/shared/types';

const t = (n: number) => ({ id: `me/app#${n}`, number: n }) as Ticket;

interface Opts {
  failOn?: number;
  skipOn?: number;
}

/** 送る道は 1 つだけ。実行が終わるのは待たないので、送り終えたかどうかだけが結果を決める */
function harness(o: Opts = {}) {
  const log: string[] = [];
  const items: ApplyItem[] = [1, 2, 3].map((n) => ({
    ticket: t(n),
    send: async () => {
      log.push(`send ${n}`);
      if (n === o.failOn) throw new Error('投稿できませんでした');
      if (n === o.skipOn) throw new SkipSend('相談が新しくなっています');
    },
  }));
  return { log, items };
}

describe('applyInOrder', () => {
  it('1 件ずつ、並んだ順に送り、送り終えたら済み（実行の終わりは待たない）', async () => {
    const h = harness();
    const p = await applyInOrder(h.items, () => {});
    expect(h.log).toEqual(['send 1', 'send 2', 'send 3']);
    expect(p.map((i) => i.state)).toEqual(['done', 'done', 'done']);
  });

  it('次の送りは、前の送りが終わってから始める', async () => {
    const order: string[] = [];
    const slow = (n: number, ms: number): ApplyItem => ({
      ticket: t(n),
      send: async () => {
        order.push(`start ${n}`);
        await new Promise((r) => setTimeout(r, ms));
        order.push(`end ${n}`);
      },
    });
    await applyInOrder([slow(1, 10), slow(2, 0)], () => {});
    expect(order).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
  });

  it('送る直前の確かめで送らなかったものは skipped にして、次に進む', async () => {
    const h = harness({ skipOn: 2 });
    const p = await applyInOrder(h.items, () => {});
    expect(p.map((i) => i.state)).toEqual(['done', 'skipped', 'done']);
    expect(p[1]!.note).toBe('相談が新しくなっています');
    expect(h.log).toEqual(['send 1', 'send 2', 'send 3']);
  });

  it('送れなかったら failed にして、そこで止め、残りは送らない（untried）', async () => {
    const h = harness({ failOn: 2 });
    const p = await applyInOrder(h.items, () => {});
    expect(h.log).toEqual(['send 1', 'send 2']);
    expect(p.map((i) => i.state)).toEqual(['done', 'failed', 'untried']);
    expect(p[1]!.note).toBe('投稿できませんでした');
  });

  it('進み具合を、変わるたびに知らせる', async () => {
    const h = harness();
    const seen: string[] = [];
    await applyInOrder(h.items, (p) =>
      seen.push(p.map((i) => i.state[0]).join('')),
    );
    expect(seen[0]).toBe('rww');
    expect(seen.at(-1)).toBe('ddd');
  });
});

describe('summarizeApply', () => {
  it('片付けのときは、片付けたと言う', async () => {
    const h = harness({ failOn: 2 });
    const p = await applyInOrder(h.items, () => {});
    expect(summarizeApply(p, 'tidy')).toEqual([
      '片付けた: #1',
      '片付けられなかった: #2（投稿できませんでした）',
      'まだ片付けていない（相談に残っています）: #3',
    ]);
  });

  it('済み、失敗、まだ送っていないものを、番号と言葉で分ける', async () => {
    const h = harness({ failOn: 2 });
    const p = await applyInOrder(h.items, () => {});
    expect(summarizeApply(p)).toEqual([
      '答えた: #1',
      '答えられなかった: #2（投稿できませんでした）',
      'まだ答えていない（相談に残っています）: #3',
    ]);
  });

  it('送らなかったものは、相談に残っていると言う', async () => {
    const h = harness({ skipOn: 2 });
    expect(summarizeApply(await applyInOrder(h.items, () => {}))).toContain(
      '答えなかった（相談に残っています）: #2（相談が新しくなっています）',
    );
  });
});

it('応答がないときは答えられなかったと断定しない', () => {
  const note = '返答は届いている可能性があります。' + CORE_STOPPED;
  expect(summarizeApply([{ ticket: t(2), state: 'failed', note }])).toEqual([
    '返答の結果を確認できません: #2（' + note + '）',
  ]);
});
