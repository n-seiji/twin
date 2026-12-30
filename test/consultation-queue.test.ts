import { describe, expect, it } from 'vitest';
import {
  EMPTY_MEMORY,
  buildQueue,
  deferConsultation,
  pinFirst,
  separateTickets,
  type AskOption,
  type QueueAsk,
  type QueueEntry,
} from '../src/renderer/consultation-queue';
import { REASON_POLICY } from '../src/shared/ask-group';
import type { Ticket, TicketKind } from '../src/shared/types';

const REASONS_NEVER_BUNDLED = Object.entries(REASON_POLICY)
  .filter(([, v]) => v === 'never')
  .map(([k]) => k);

const ticket = (n: number, over: Partial<Ticket> = {}): Ticket => ({
  id: `me/app#${n}`,
  repo: 'me/app',
  number: n,
  title: `t${n}`,
  body: '',
  author: 'me',
  url: '',
  state: 'open',
  labels: [],
  stage: 'review',
  kind: 'docs',
  route: ['problem', 'review', 'done'],
  needsHuman: true,
  updatedAt: '2026-12-01T00:00:00Z',
  ...over,
});

const opt = (
  number: number,
  text: string,
  recommended = false,
  needsInput = false,
  consequence = '',
): AskOption => ({ number, text, recommended, needsInput, consequence });

const MERGE_OPTIONS = [opt(1, 'マージする', true), opt(2, 'マージしない')];

const ask = (
  reason: string,
  options: AskOption[] = MERGE_OPTIONS,
  blocked?: string,
): QueueAsk => ({
  reason,
  options,
  ...(blocked === undefined ? {} : { blocked }),
});

const entry = (
  n: number,
  a: QueueAsk | undefined,
  over: Partial<Ticket> = {},
): QueueEntry => ({ ticket: ticket(n, over), ask: a });

const numbers = (cs: { tickets: Ticket[] }[]) =>
  cs.map((c) => c.tickets.map((t) => t.number));

describe('buildQueue: まとめる', () => {
  it('理由・種類・選択肢・おすすめが同じものは 1 つの相談にまとめる', () => {
    const q = buildQueue(
      [entry(1, ask('merge')), entry(2, ask('merge')), entry(3, ask('merge'))],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[1, 2, 3]]);
  });

  it('おすすめが、分身のおすすめか、そうでないかで違えばまとめない', () => {
    const twin = [
      { ...opt(1, 'マージする', true), recommendedBy: 'twin' as const },
      opt(2, 'マージしない'),
    ];
    const q = buildQueue(
      [entry(1, ask('merge')), entry(2, ask('merge', twin))],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[1], [2]]);
  });

  it('理由が違えばまとめない', () => {
    const q = buildQueue(
      [entry(1, ask('merge')), entry(2, ask('merge_head'))],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[1], [2]]);
  });

  it('チケットの種類が違えばまとめない', () => {
    const kinds: TicketKind[] = ['docs', 'feature'];
    const q = buildQueue(
      kinds.map((kind, i) => entry(i + 1, ask('merge'), { kind })),
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[1], [2]]);
  });

  it('選択肢の集まりが違えばまとめない（文が 1 つ違うだけでも）', () => {
    const q = buildQueue(
      [
        entry(1, ask('merge')),
        entry(2, ask('merge', [opt(1, 'マージする', true), opt(2, '待つ')])),
      ],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[1], [2]]);
  });

  it('選択肢の並びが違っても、集まりと番号が同じならまとめる', () => {
    const q = buildQueue(
      [
        entry(1, ask('merge')),
        entry(
          2,
          ask('merge', [opt(2, 'マージしない'), opt(1, 'マージする', true)]),
        ),
      ],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[1, 2]]);
  });

  it('おすすめが違えばまとめない', () => {
    const q = buildQueue(
      [
        entry(1, ask('merge')),
        entry(
          2,
          ask('merge', [opt(1, 'マージする'), opt(2, 'マージしない', true)]),
        ),
      ],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[1], [2]]);
  });

  it('おすすめが無いものはまとめない（同じ形でも）', () => {
    const none = [opt(1, 'A'), opt(2, 'B')];
    const q = buildQueue(
      [entry(1, ask('agent', none)), entry(2, ask('agent', none))],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[1], [2]]);
  });

  it('相談がまだ読めていないものはまとめない', () => {
    const q = buildQueue(
      [entry(1, undefined), entry(2, undefined), entry(3, ask('merge'))],
      EMPTY_MEMORY,
    );
    expect(q).toHaveLength(3);
    expect(q.every((c) => c.tickets.length === 1)).toBe(true);
  });

  it('おすすめが貼る欄を要る案なら、まとめない', () => {
    const o = [opt(1, '実行して貼る', true, true), opt(2, 'やめる')];
    const q = buildQueue(
      [entry(1, ask('agent', o)), entry(2, ask('agent', o))],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[1], [2]]);
  });

  it('おすすめでない案が書く欄を要るだけなら、まとめる（マージの確認の「直してほしい点を書く」）', () => {
    const o = [
      opt(1, 'マージする', true),
      opt(2, '直してほしい点を書く', false, true),
    ];
    const q = buildQueue(
      [entry(1, ask('merge', o)), entry(2, ask('merge', o))],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[1, 2]]);
  });

  it('まとめから外したチケットは、それぞれ単独の相談になる', () => {
    const entries = [1, 2, 3].map((n) => entry(n, ask('merge')));
    const mem = separateTickets(EMPTY_MEMORY, [ticket(2)]);
    expect(numbers(buildQueue(entries, mem))).toEqual([[1, 3], [2]]);
  });
});

describe('buildQueue: 順番', () => {
  it('止まっている・許可が要る相談を、マージの確認より先に出す', () => {
    const q = buildQueue(
      [
        entry(1, ask('merge')),
        entry(
          2,
          ask('external_send', [opt(1, '許す', true), opt(2, '許さない')]),
        ),
        entry(3, ask('agent', [opt(1, 'A', true), opt(2, 'B')])),
      ],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[2], [3], [1]]);
  });

  it('同じ種類では、いくつのチケットが進むようになるかが多いものを先に出す', () => {
    const q = buildQueue(
      [
        entry(1, ask('merge', [opt(1, 'X', true)]), {
          updatedAt: '2026-11-01T00:00:00Z',
        }),
        entry(2, ask('merge')),
        entry(3, ask('merge')),
      ],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[2, 3], [1]]);
  });

  it('それも同じなら、待たせている時間が長い（更新が古い）ものを先に出す', () => {
    const o1 = [opt(1, 'A', true)];
    const o2 = [opt(1, 'B', true)];
    const q = buildQueue(
      [
        entry(1, ask('agent', o1), { updatedAt: '2026-12-03T00:00:00Z' }),
        entry(2, ask('agent', o2), { updatedAt: '2026-12-01T00:00:00Z' }),
      ],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[2], [1]]);
  });

  it('すべて同じなら、渡された順のまま', () => {
    const o = (t: string) => [opt(1, t, true)];
    const q = buildQueue(
      [
        entry(5, ask('agent', o('A'))),
        entry(3, ask('agent', o('B'))),
        entry(9, ask('agent', o('C'))),
      ],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[5], [3], [9]]);
  });
});

describe('buildQueue: あとで', () => {
  const entries = () => [
    entry(1, ask('agent', [opt(1, 'A', true)]), {
      updatedAt: '2026-12-01T00:00:00Z',
    }),
    entry(2, ask('agent', [opt(1, 'B', true)]), {
      updatedAt: '2026-12-02T00:00:00Z',
    }),
    entry(3, ask('merge'), { updatedAt: '2026-12-03T00:00:00Z' }),
  ];

  it('あとでにした相談は、ほかの相談のあとに回る', () => {
    const first = buildQueue(entries(), EMPTY_MEMORY)[0]!;
    const mem = deferConsultation(EMPTY_MEMORY, first);
    expect(numbers(buildQueue(entries(), mem))).toEqual([[2], [3], [1]]);
  });

  it('あとでを重ねると、先にあとでにしたものから戻ってくる', () => {
    let mem = EMPTY_MEMORY;
    mem = deferConsultation(mem, buildQueue(entries(), mem)[0]!);
    mem = deferConsultation(mem, buildQueue(entries(), mem)[0]!);
    expect(numbers(buildQueue(entries(), mem))).toEqual([[3], [1], [2]]);
  });

  it('全部をあとでにしても、相談は消えない', () => {
    let mem = EMPTY_MEMORY;
    for (let i = 0; i < 3; i++)
      mem = deferConsultation(mem, buildQueue(entries(), mem)[0]!);
    expect(buildQueue(entries(), mem)).toHaveLength(3);
  });

  it('チケットが変わる（更新日時が変わる）と、あとでは解かれて元の順に戻る', () => {
    const first = buildQueue(entries(), EMPTY_MEMORY)[0]!;
    const mem = deferConsultation(EMPTY_MEMORY, first);
    const changed = entries();
    changed[0] = entry(1, ask('agent', [opt(1, 'A', true)]), {
      updatedAt: '2026-12-01T00:05:00Z',
    });
    expect(numbers(buildQueue(changed, mem))[0]).toEqual([1]);
  });

  it('まとめた相談をあとでにすると、そのまとまりのまま後ろへ回る', () => {
    const e = [
      entry(1, ask('merge')),
      entry(2, ask('merge')),
      entry(3, ask('agent', [opt(1, 'A', true)])),
    ];
    const mem = deferConsultation(
      EMPTY_MEMORY,
      buildQueue(e, EMPTY_MEMORY)[1]!,
    );
    expect(numbers(buildQueue(e, mem))).toEqual([[3], [1, 2]]);
  });
});

describe('buildQueue: 順番の理由', () => {
  it('止まっているものは「分身が止まっています」', () => {
    const q = buildQueue(
      [entry(1, ask('agent', [opt(1, 'A', true)])), entry(2, ask('merge'))],
      EMPTY_MEMORY,
    );
    expect(q[0]!.why).toBe('分身が止まっています');
  });

  it('許可が要るものは、許可を待っていると言う', () => {
    const q = buildQueue(
      [entry(1, ask('open_pr', [opt(1, 'A', true)])), entry(2, ask('merge'))],
      EMPTY_MEMORY,
    );
    expect(q[0]!.why).toBe('分身が許可を待っています');
  });

  it('同じ種類で、まとめた件数が多くて先なら「N 件まとめて答えられます」', () => {
    const q = buildQueue(
      [
        entry(1, ask('merge')),
        entry(2, ask('merge')),
        entry(3, ask('merge')),
        entry(4, ask('merge')),
        entry(5, ask('merge', [opt(1, 'X', true)])),
      ],
      EMPTY_MEMORY,
    );
    expect(q[0]!.why).toBe('4 件まとめて答えられます');
  });

  it('件数も同じで、古いから先なら「いちばん長く待っています」', () => {
    const q = buildQueue(
      [
        entry(1, ask('agent', [opt(1, 'A', true)]), {
          updatedAt: '2026-12-03T00:00:00Z',
        }),
        entry(2, ask('agent', [opt(1, 'B', true)]), {
          updatedAt: '2026-12-01T00:00:00Z',
        }),
      ],
      EMPTY_MEMORY,
    );
    expect(q[0]!.why).toBe('いちばん長く待っています');
  });

  it('マージの確認だけが残ったときは、作業は終わっていると言う', () => {
    const q = buildQueue([entry(1, ask('merge'))], EMPTY_MEMORY);
    expect(q[0]!.why).toBe('作業は終わっていて、あとは確認だけです');
  });

  it('あとでにしたものは、その旨を言う', () => {
    const e = [
      entry(1, ask('merge')),
      entry(2, ask('agent', [opt(1, 'A', true)])),
    ];
    const mem = deferConsultation(
      EMPTY_MEMORY,
      buildQueue(e, EMPTY_MEMORY)[0]!,
    );
    const q = buildQueue(e, mem);
    expect(q.at(-1)!.why).toBe('あとに回していたものです');
  });
});

describe('buildQueue: まとめる条件を絞る（読んでいないものに答えない）', () => {
  const withConsequence = (c: string) => [
    opt(1, 'マージする', true, false, c),
    opt(2, 'マージしない'),
  ];

  it('「選ぶと」の文が違えば、番号と文が同じでもまとめない', () => {
    const q = buildQueue(
      [
        entry(1, ask('merge', withConsequence('PR をマージする'))),
        entry(2, ask('merge', withConsequence('全く別の結果になる'))),
      ],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[1], [2]]);
  });

  it('入力が要るかどうかが違えば、まとめない', () => {
    const q = buildQueue(
      [
        entry(1, ask('merge', [opt(1, 'A', true), opt(2, 'B')])),
        entry(2, ask('merge', [opt(1, 'A', true), opt(2, 'B', false, true)])),
      ],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[1], [2]]);
  });

  const perm = (blocked?: string, consequence = 'x') =>
    ask(
      'deploy',
      [
        opt(1, 'この操作なしで続けさせる', true, false, consequence),
        opt(2, '自分で実行してから続けさせる'),
      ],
      blocked,
    );

  it('許可の確認は、止めた操作が同じものだけをまとめる', () => {
    const q = buildQueue(
      [
        entry(1, perm('git push origin main')),
        entry(2, perm('git push origin main')),
        entry(3, perm('rm -rf build')),
      ],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[1, 2], [3]]);
  });

  it('許可の確認で、止めた操作を読めていなければ、まとめない', () => {
    const q = buildQueue(
      [entry(1, perm(undefined)), entry(2, perm(undefined))],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[1], [2]]);
  });

  it('許可の確認で、止めた操作が同じでも「選ぶと」が違えば、まとめない（レビュアーが見つけた再現）', () => {
    const q = buildQueue(
      [
        entry(1, perm('git push', 'A')),
        entry(2, perm('git push', '全く別の結果')),
      ],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[1], [2]]);
  });

  it('文面をモデルが書く reason は、同じ形でもまとめない', () => {
    for (const reason of REASONS_NEVER_BUNDLED) {
      const a = ask(reason, [opt(1, 'A', true), opt(2, 'B')]);
      const q = buildQueue([entry(1, a), entry(2, a)], EMPTY_MEMORY);
      expect(numbers(q), reason).toEqual([[1], [2]]);
    }
  });

  it('知らない reason は、まとめない側に倒す', () => {
    const a = ask('brand_new_reason');
    const q = buildQueue([entry(1, a), entry(2, a)], EMPTY_MEMORY);
    expect(numbers(q)).toEqual([[1], [2]]);
  });

  it('読めない更新日時があっても、並びは入力の順によらず同じ', () => {
    const e = (n: number, updatedAt: string) =>
      entry(n, ask('agent', [opt(1, `A${n}`, true)]), { updatedAt });
    const x = e(1, 'bad');
    const y = e(2, '2026-12-01T00:00:00Z');
    const z = e(3, '2026-11-01T00:00:00Z');
    expect(numbers(buildQueue([x, y, z], EMPTY_MEMORY))).toEqual(
      numbers(buildQueue([y, z, x], EMPTY_MEMORY)),
    );
  });
});

describe('buildQueue: 位置の理由は列ぜんたいで本当のものだけ', () => {
  const stuck = (n: number, updatedAt: string) =>
    entry(n, ask('agent', [opt(1, `A${n}`, true)]), { updatedAt });

  it('次の相談より古くても、もっと古いものが後ろにあれば「いちばん長く待っています」とは言わない', () => {
    // 件数が多いものが先なので、2 件のまとまりが 2 つ、そのあとに最も古い 1 件が来る
    const deploy = (n: number, cmd: string, updatedAt: string) =>
      entry(
        n,
        ask(
          'deploy',
          [opt(1, 'この操作なしで続けさせる', true), opt(2, '自分で実行する')],
          cmd,
        ),
        { updatedAt },
      );
    const q = buildQueue(
      [
        deploy(1, 'X', '2026-12-05T00:00:00Z'),
        deploy(2, 'X', '2026-12-05T00:00:00Z'),
        deploy(3, 'Y', '2026-12-06T00:00:00Z'),
        deploy(4, 'Y', '2026-12-06T00:00:00Z'),
        deploy(5, 'Z', '2026-12-01T00:00:00Z'),
      ],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[1, 2], [3, 4], [5]]);
    // 先頭は次より古いが、5 のほうがもっと古い。同じ件数の次があるので、件数も決め手ではない
    expect(q[0]!.why).toBe('分身が許可を待っています');
  });

  it('同じ時刻のものと並ぶなら、いちばん長いとは言わず、種類の理由にする', () => {
    const q = buildQueue(
      [stuck(1, '2026-12-01T00:00:00Z'), stuck(2, '2026-12-01T00:00:00Z')],
      EMPTY_MEMORY,
    );
    expect(q[0]!.why).toBe('分身が止まっています');
  });

  it('件数が決め手でなければ、「N 件まとめて」と言わない（同じ件数のものがほかにある）', () => {
    const q = buildQueue(
      [
        entry(1, ask('merge')),
        entry(2, ask('merge')),
        entry(3, ask('merge', [opt(1, 'X', true)])),
        entry(4, ask('merge', [opt(1, 'X', true)])),
      ],
      EMPTY_MEMORY,
    );
    expect(q[0]!.why).toBe('作業は終わっていて、あとは確認だけです');
  });
});

describe('pinFirst: 渡す途中の相談を先頭に固定する', () => {
  const keyOf = (s: string) => s;
  it('その相談を先頭にし、ほかの順番は変えない', () => {
    expect(pinFirst(['a', 'b', 'c'], 'c', keyOf)).toEqual(['c', 'a', 'b']);
  });
  it('すでに先頭なら、そのまま', () => {
    const q = ['a', 'b'];
    expect(pinFirst(q, 'a', keyOf)).toBe(q);
  });
  it('固定する相談が無い、または列に無いなら、そのまま', () => {
    const q = ['a', 'b'];
    expect(pinFirst(q, undefined, keyOf)).toBe(q);
    expect(pinFirst(q, 'z', keyOf)).toBe(q);
  });
});

describe('buildQueue: 閉じた PR の確認', () => {
  const closed = (n: number, over: Partial<Ticket> = {}) =>
    entry(n, { ...ask('merge'), closedPr: true }, over);

  it('閉じた PR のものは、おすすめが無くても 1 つにまとめる（件数も数える）', () => {
    const noRec = [opt(1, 'マージする'), opt(2, 'マージしない')];
    const q = buildQueue(
      [
        entry(1, { ...ask('merge', noRec), closedPr: true }),
        entry(2, { ...ask('merge', noRec), closedPr: true }),
      ],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[1, 2]]);
    expect(q[0]!.closed).toBe(true);
  });

  it('閉じた PR のものと、開いている PR のマージ確認は、同じまとまりに入れない', () => {
    const q = buildQueue(
      [closed(1), entry(2, ask('merge')), closed(3), entry(4, ask('merge'))],
      EMPTY_MEMORY,
    );
    expect(numbers(q).map((n) => n.toSorted())).toEqual(
      expect.arrayContaining([
        [1, 3],
        [2, 4],
      ]),
    );
    expect(q).toHaveLength(2);
    expect(q.find((c) => c.tickets.some((t) => t.number === 2))!.closed).toBe(
      false,
    );
  });

  it('merge と merge_head の閉じた PR は、まとめてよい（どちらも同じ状態）', () => {
    const q = buildQueue(
      [closed(1), entry(2, { ...ask('merge_head'), closedPr: true })],
      EMPTY_MEMORY,
    );
    expect(numbers(q)).toEqual([[1, 2]]);
  });

  it('種類が違えば、まとめない（今のマージ確認と同じ）', () => {
    const q = buildQueue(
      [closed(1, { kind: 'docs' }), closed(2, { kind: 'bug' })],
      EMPTY_MEMORY,
    );
    expect(q).toHaveLength(2);
  });
});
