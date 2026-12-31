import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunOptions, AgentRunResult } from '../src/core/agent';
import { TwinHome } from '../src/core/home';
import { costStatus } from '../src/core/costs';
import {
  BACKFILL_BODY_MAX_CHARS,
  BACKFILL_MAX_BUDGET_USD,
  BACKFILL_MAX_TICKETS,
  BACKFILL_RETRY_PAUSE_MS,
  PriorityBackfill,
  backfillPrompt,
  parseBackfillOutput,
  ticketsNeedingPriority,
} from '../src/core/priority-backfill';
import {
  TICKET_PRIORITY_FILE,
  recordOwnerPriority,
  recordTwinPriority,
  storedPriorities,
} from '../src/core/ticket-priority';
import type { Ticket } from '../src/shared/types';

const auth = { mode: 'subscription' } as const;
const criteria = {
  urgent: '今週のリリースに絡む',
  important: '売上に直結する',
};

const ticket = (n: number, over: Partial<Ticket> = {}): Ticket =>
  ({
    id: `me/app#${n}`,
    repo: 'me/app',
    number: n,
    title: `課題${n}`,
    body: `本文${n}`,
    state: 'open',
    stage: 'implementation',
    kind: 'bug',
    ...over,
  }) as Ticket;

describe('ticketsNeedingPriority: どのチケットに付けるか', () => {
  it('開いていて、done でなく、優先度が無く、まだ試していないものだけ', () => {
    const tickets = [
      ticket(1),
      ticket(2, { state: 'closed' }),
      ticket(3, { stage: 'done' }),
      ticket(4, {
        priority: {
          urgent: true,
          important: true,
          reason: '',
          by: 'owner',
          at: 'x',
        },
      }),
      ticket(5),
    ];
    expect(
      ticketsNeedingPriority(tickets, new Set(['me/app#5'])).map((t) => t.id),
    ).toEqual(['me/app#1']);
  });
});

describe('backfillPrompt: モデルに渡す入力', () => {
  it('チケットの id・題・種類・ステージ・本文と、本人の基準が入る', () => {
    const p = backfillPrompt([ticket(1)], criteria);
    for (const s of [
      'me/app#1',
      '課題1',
      'bug',
      'implementation',
      '本文1',
      criteria.urgent,
      criteria.important,
    ])
      expect(p).toContain(s);
  });

  it('長い本文は上限で切る', () => {
    const p = backfillPrompt(
      [ticket(1, { body: 'あ'.repeat(BACKFILL_BODY_MAX_CHARS + 50) })],
      criteria,
    );
    expect(p).toContain('あ'.repeat(BACKFILL_BODY_MAX_CHARS));
    expect(p).not.toContain('あ'.repeat(BACKFILL_BODY_MAX_CHARS + 1));
  });
});

describe('parseBackfillOutput: 答えを境界で確かめる', () => {
  const requested = new Set(['me/app#1', 'me/app#2']);
  const entry = (over: Record<string, unknown> = {}) => ({
    ticket: 'me/app#1',
    urgent: true,
    important: false,
    priority_reason: '理由',
    ...over,
  });

  it('頼んでいない id と、真偽値でない値の行は捨てる', () => {
    const out = parseBackfillOutput(
      JSON.stringify([
        entry(),
        entry({ ticket: 'me/app#99' }),
        entry({ ticket: 'me/app#2', urgent: 'はい' }),
        entry({ ticket: 'me/app#2', important: 1 }),
      ]),
      requested,
    );
    expect(out).toEqual([
      { ticket: 'me/app#1', urgent: true, important: false, reason: '理由' },
    ]);
  });

  it('コードブロックで囲まれていても読める', () => {
    expect(
      parseBackfillOutput(
        `\`\`\`json\n${JSON.stringify([entry()])}\n\`\`\``,
        requested,
      ),
    ).toHaveLength(1);
  });

  it('JSON の配列でなければ、握りつぶさず投げる', () => {
    expect(() => parseBackfillOutput('分かりません', requested)).toThrow();
    expect(() => parseBackfillOutput('{"a":1}', requested)).toThrow();
    expect(() => parseBackfillOutput(undefined, requested)).toThrow();
  });
});

describe('PriorityBackfill', () => {
  let home: TwinHome;
  beforeEach(() => {
    home = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-bf-')));
    home.ensure();
  });

  const reply = (
    entries: unknown[],
    over: Partial<AgentRunResult> = {},
  ): AgentRunResult => ({
    ok: true,
    text: JSON.stringify(entries),
    costUsd: 0.07,
    turns: 1,
    blocked: [],
    ...over,
  });
  const e = (n: number, urgent = true) => ({
    ticket: `me/app#${n}`,
    urgent,
    important: true,
    priority_reason: `理由${n}`,
  });
  const make = (agent: (o: AgentRunOptions) => Promise<AgentRunResult>) => {
    const onRecorded = vi.fn();
    // 時計は進められる（失敗のあとの休みを確かめるため）
    const clock = { at: new Date() };
    const backfill = new PriorityBackfill({
      home,
      agent,
      now: () => clock.at,
      onRecorded,
    });
    const advance = (ms: number) => {
      clock.at = new Date(clock.at.getTime() + ms);
    };
    return { backfill, onRecorded, advance };
  };
  const logged = () =>
    fs
      .readdirSync(path.join(home.dir, 'logs'))
      .flatMap((f) =>
        home.readJsonl<{ event: string; text: string }>(`logs/${f}`),
      );

  it.each(['読めない', '書込権限なし', '保存失敗', '費用の保存失敗'])(
    '%s のまま24時間更新しても同じ判定に二度課金しない',
    async (failure) => {
      const agent = vi.fn(async () => reply([e(1)], { costUsd: 0.3 }));
      const { backfill, advance } = make(agent);
      const file = home.file(TICKET_PRIORITY_FILE);
      if (failure === '読めない') fs.mkdirSync(file);
      if (failure === '書込権限なし')
        fs.writeFileSync(file, '', { mode: 0o400 });
      const append = home.appendJsonl.bind(home);
      vi.spyOn(home, 'appendJsonl').mockImplementation((name, ...args) => {
        if (
          (failure === '保存失敗' && name === TICKET_PRIORITY_FILE) ||
          (failure === '費用の保存失敗' && name === 'runs.jsonl')
        )
          throw new Error('容量不足');
        append(name, ...args);
      });
      for (let i = 0; i < 1440; i++) {
        await backfill.run([ticket(1)], criteria, auth);
        advance(60000);
      }
      const paid = failure.endsWith('保存失敗');
      expect(agent).toHaveBeenCalledTimes(paid ? 1 : 0);
      expect(
        home.readJsonl<{ costUsd: number }>('runs.jsonl').map((r) => r.costUsd),
      ).toEqual(failure === '保存失敗' ? [0.3] : []);
    },
  );

  it('費用を保存できなくても優先度は残し、復旧したら別の課題を補完する', async () => {
    const file = home.file('runs.jsonl');
    const agent = vi
      .fn()
      .mockImplementationOnce(async () => {
        fs.writeFileSync(file, '', { mode: 0o400 });
        return reply([e(1)]);
      })
      .mockResolvedValueOnce(reply([e(2)]));
    const { backfill } = make(agent);
    await backfill.run([ticket(1)], criteria, auth);
    expect(storedPriorities(home)['me/app#1']?.reason).toBe('理由1');
    fs.chmodSync(file, 0o600);
    await backfill.run([ticket(1), ticket(2)], criteria, auth);
    expect(storedPriorities(home)['me/app#2']?.reason).toBe('理由2');
    expect(agent).toHaveBeenCalledTimes(2);
    expect(costStatus(home).spentThisMonthUsd).toBeCloseTo(0.14);
    expect(home.readJsonl('runs.jsonl')).toHaveLength(2);
  });

  it('保存を待つ間に課題が変わったら古い判断を使わず、この起動で二重に課金しない', async () => {
    const agent = vi.fn(async () => reply([e(1)]));
    const { backfill, advance } = make(agent);
    const append = home.appendJsonl.bind(home);
    const spy = vi
      .spyOn(home, 'appendJsonl')
      .mockImplementation((name, ...args) => {
        if (name === TICKET_PRIORITY_FILE) throw new Error('容量不足');
        append(name, ...args);
      });
    await backfill.run([ticket(1)], criteria, auth);
    spy.mockRestore();
    advance(BACKFILL_RETRY_PAUSE_MS);
    await backfill.run([ticket(1, { body: '変更後' })], criteria, auth);
    expect(storedPriorities(home)).toEqual({});
    expect(agent).toHaveBeenCalledTimes(1);
  });

  it('同じ課題の有効な答えが複数なら最後を保存する', async () => {
    const { backfill } = make(async () => reply([e(1), e(1, false)]));
    await backfill.run([ticket(1)], criteria, auth);
    expect(storedPriorities(home)['me/app#1']?.urgent).toBe(false);
  });

  it('途中で保存できなくても保存済みの分を知らせ、休みの後に残りだけを補う', async () => {
    const agent = vi.fn(async (_options: AgentRunOptions) =>
      reply([e(1), e(2), e(3), e(4)]),
    );
    const { backfill, onRecorded, advance } = make(agent);
    const list = [1, 2, 3, 4, 5].map((n) => ticket(n));
    const append = home.appendJsonl.bind(home);
    onRecorded.mockImplementationOnce(() => {
      throw new Error('通知失敗');
    });
    let writes = 0;
    const spy = vi
      .spyOn(home, 'appendJsonl')
      .mockImplementation((name, ...args) => {
        if (name === TICKET_PRIORITY_FILE && ++writes === 2)
          throw new Error('保存に失敗');
        append(name, ...args);
      });
    await backfill.run(list, criteria, auth);
    spy.mockRestore();
    expect(Object.keys(storedPriorities(home))).toEqual(['me/app#1']);
    expect.soft(onRecorded).toHaveBeenCalledTimes(1);
    expect(
      logged().some(
        (l) => l.event === 'error' && l.text.includes('保存に失敗'),
      ),
    ).toBe(true);
    advance(BACKFILL_RETRY_PAUSE_MS - 1);
    await backfill.run(list, criteria, auth);
    expect(agent).toHaveBeenCalledTimes(1);
    list[2] = ticket(3, {
      priority: recordOwnerPriority(home, 'me/app#3', {
        urgent: false,
        important: false,
      }),
    });
    advance(1);
    await backfill.run(list, criteria, auth);
    expect(agent).toHaveBeenCalledTimes(1);
    expect.soft(onRecorded).toHaveBeenCalledTimes(2);
    expect(storedPriorities(home)['me/app#3']?.by).toBe('owner');
    expect(
      home
        .readJsonl<{ ticket: string }>(TICKET_PRIORITY_FILE)
        .map((r) => r.ticket),
    ).toEqual(['me/app#1', 'me/app#3', 'me/app#2', 'me/app#4']);
  });
  it('未設定のチケットをモデル 1 回でまとめて付け、費用を今月に数え、画面に知らせる', async () => {
    const agent = vi.fn(async () => reply([e(1), e(2, false), e(3)]));
    const { backfill, onRecorded } = make(agent);
    await backfill.run([ticket(1), ticket(2), ticket(3)], criteria, auth);

    expect(agent).toHaveBeenCalledTimes(1);
    const o = agent.mock.calls[0]![0];
    expect(o.noTools).toBe(true);
    expect(o.maxBudgetUsd).toBe(BACKFILL_MAX_BUDGET_USD);
    expect(storedPriorities(home)['me/app#2']).toMatchObject({
      urgent: false,
      important: true,
      by: 'twin',
      reason: '理由2',
    });
    expect(Object.keys(storedPriorities(home))).toHaveLength(3);
    expect(costStatus(home).spentThisMonthUsd).toBeCloseTo(0.07);
    expect(onRecorded).toHaveBeenCalledTimes(1);
  });

  it('本人が付けた優先度は書き換えない', async () => {
    recordOwnerPriority(home, 'me/app#1', { urgent: false, important: false });
    const { backfill } = make(async () => reply([e(1)]));
    // 本人が付けたあとに一覧へ届いた古い一覧（優先度が付いていない）でも、記録の側で守る
    await backfill.run([ticket(1)], criteria, auth);
    expect(storedPriorities(home)['me/app#1']).toMatchObject({
      by: 'owner',
      urgent: false,
    });
  });

  it('モデルが答えたのに飛ばしたチケットは、再起動まで試し直さない', async () => {
    const agent = vi
      .fn()
      .mockResolvedValueOnce(reply([e(1)]))
      .mockResolvedValue(reply([e(2)]));
    const { backfill, advance } = make(agent);
    const list = [ticket(1), ticket(2)];
    await backfill.run(list, criteria, auth);
    advance(BACKFILL_RETRY_PAUSE_MS * 2);
    await backfill.run(list.slice(1), criteria, auth);
    expect(agent).toHaveBeenCalledTimes(1);
    expect(storedPriorities(home)['me/app#2']).toBeUndefined();
  });

  it('呼び出しが失敗しても投げず、原因を logs に残し、休みのあいだはモデルを呼ばず、休みが明けたら同じチケットを試し直す', async () => {
    const agent = vi
      .fn()
      .mockResolvedValueOnce(
        reply([], { ok: false, text: undefined, error: 'boom', costUsd: 0.01 }),
      )
      .mockResolvedValue(reply([e(1)]));
    const { backfill, onRecorded, advance } = make(agent);
    await expect(
      backfill.run([ticket(1)], criteria, auth),
    ).resolves.toBeUndefined();
    expect(onRecorded).not.toHaveBeenCalled();
    expect(
      logged().some((l) => l.event === 'error' && l.text.includes('boom')),
    ).toBe(true);
    expect(costStatus(home).spentThisMonthUsd).toBeCloseTo(0.01);

    advance(BACKFILL_RETRY_PAUSE_MS - 1);
    await backfill.run([ticket(1)], criteria, auth);
    expect(agent).toHaveBeenCalledTimes(1);

    advance(1);
    await backfill.run([ticket(1)], criteria, auth);
    expect(agent).toHaveBeenCalledTimes(2);
    expect(storedPriorities(home)['me/app#1']).toBeDefined();
  });

  it('答えの形が崩れていても失敗として休み、チケットは試したことにしない', async () => {
    const agent = vi
      .fn()
      .mockResolvedValueOnce(reply([], { text: '分かりません' }))
      .mockResolvedValue(reply([e(1)]));
    const { backfill, advance } = make(agent);
    await backfill.run([ticket(1)], criteria, auth);
    await backfill.run([ticket(1)], criteria, auth);
    expect(agent).toHaveBeenCalledTimes(1);
    advance(BACKFILL_RETRY_PAUSE_MS);
    await backfill.run([ticket(1)], criteria, auth);
    expect(agent).toHaveBeenCalledTimes(2);
  });

  it('同時には 1 つだけ動く', async () => {
    let release!: () => void;
    const agent = vi.fn(
      () =>
        new Promise<AgentRunResult>((resolve) => {
          release = () => resolve(reply([e(1)]));
        }),
    );
    const { backfill } = make(agent);
    const first = backfill.run([ticket(1)], criteria, auth);
    await backfill.run([ticket(1), ticket(2)], criteria, auth);
    release();
    await first;
    expect(agent).toHaveBeenCalledTimes(1);
  });

  it('今月の予算が尽きていれば、モデルを呼ばずに logs に残す', async () => {
    home.saveConfig({
      ...home.loadConfig(),
      claude: { ...home.loadConfig().claude, monthly_budget_usd: 1 },
    });
    home.appendJsonl('runs.jsonl', {
      ticket: 'x',
      role: 'chat',
      ok: true,
      costUsd: 1,
      turns: 1,
      at: new Date().toISOString(),
    });
    const agent = vi.fn();
    const { backfill, advance } = make(agent);
    await backfill.run([ticket(1)], criteria, auth);
    expect(agent).not.toHaveBeenCalled();
    expect(logged().some((l) => l.text.includes('予算'))).toBe(true);
    // 予算切れも失敗と同じに休む（一覧の読み込みのたびに確かめ直さない）
    await backfill.run([ticket(1)], criteria, auth);
    expect(logged().filter((l) => l.text.includes('予算'))).toHaveLength(1);
    advance(BACKFILL_RETRY_PAUSE_MS);
    await backfill.run([ticket(1)], criteria, auth);
    expect(logged().filter((l) => l.text.includes('予算'))).toHaveLength(2);
  });

  it('モデルが答えるあいだに優先度が付いたチケットは、書かない', async () => {
    const { backfill } = make(async () => {
      // 振り分けが、補完の呼び出しの最中に先に付けた
      recordTwinPriority(
        home,
        'me/app#1',
        { urgent: false, important: false, reason: '振り分け' },
        new Date('2026-06-15T09:00:01Z'),
      );
      return reply([e(1), e(2)]);
    });
    await backfill.run([ticket(1), ticket(2)], criteria, auth);
    expect(storedPriorities(home)['me/app#1']).toMatchObject({
      reason: '振り分け',
      urgent: false,
    });
    expect(storedPriorities(home)['me/app#2']).toMatchObject({ urgent: true });
  });

  it('1 回の呼び出しは上限の件数までで、残りは次の読み込みで付ける', async () => {
    const agent = vi.fn(async (o: AgentRunOptions) => {
      const sent = [...o.prompt.matchAll(/"ticket": "(me\/app#\d+)"/g)].map(
        (m) => m[1],
      );
      return reply(
        sent.map((id) => ({
          ticket: id,
          urgent: true,
          important: true,
          priority_reason: 'r',
        })),
      );
    });
    const { backfill } = make(agent);
    const list = Array.from({ length: BACKFILL_MAX_TICKETS + 5 }, (_, i) =>
      ticket(i + 1),
    );
    await backfill.run(list, criteria, auth);
    expect(Object.keys(storedPriorities(home))).toHaveLength(
      BACKFILL_MAX_TICKETS,
    );
    await backfill.run(list, criteria, auth);
    expect(agent).toHaveBeenCalledTimes(2);
    expect(Object.keys(storedPriorities(home))).toHaveLength(
      BACKFILL_MAX_TICKETS + 5,
    );
  });
});

describe('TwinService.listTickets の補完', () => {
  it('一覧はモデルを待たずに返し、付け終わったら画面に知らせ、次の一覧に優先度が載る', async () => {
    const { TwinService } = await import('../src/core/service');
    const home = new TwinHome(
      fs.mkdtempSync(path.join(os.tmpdir(), 'twin-bf-svc-')),
    );
    home.ensure();
    home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
    const tracker = {
      listTickets: async () => [ticket(1)],
      listBranchFiles: async () => [],
    } as never;
    let release!: () => void;
    const agent = vi.fn(
      () =>
        new Promise<AgentRunResult>((resolve) => {
          release = () =>
            resolve({
              ok: true,
              text: JSON.stringify([
                {
                  ticket: 'me/app#1',
                  urgent: true,
                  important: true,
                  priority_reason: '理由',
                },
              ]),
              costUsd: 0.01,
              turns: 1,
              blocked: [],
            });
        }),
    );
    const onRunState = vi.fn();
    const service = new TwinService(
      home,
      { onRunEvent: () => {}, onRunState },
      { tracker, workspaces: {} as never, agent },
    );

    const first = await service.listTickets(auth);
    expect(first[0]?.priority).toBeUndefined();
    expect(onRunState).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(agent).toHaveBeenCalled());
    release();
    await vi.waitFor(() => expect(onRunState).toHaveBeenCalled());
    expect((await service.listTickets(auth))[0]?.priority).toMatchObject({
      urgent: true,
      by: 'twin',
    });
    expect(agent).toHaveBeenCalledTimes(1);
  });

  it('補完のモデル呼び出しの最中でも、本人の「分身に聞く」は断られない', async () => {
    const { TwinService } = await import('../src/core/service');
    const home = new TwinHome(
      fs.mkdtempSync(path.join(os.tmpdir(), 'twin-bf-lock-')),
    );
    home.ensure();
    home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
    const tracker = {
      listTickets: async () => [
        ticket(1, { updatedAt: '2026-12-07T01:00:00Z' }),
      ],
      listBranchFiles: async () => [],
      viewer: async () => 'me',
      getComments: async () => [],
    } as never;
    let release!: () => void;
    const agent = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<AgentRunResult>((resolve) => {
            release = () =>
              resolve({
                ok: true,
                text: '[]',
                costUsd: 0,
                turns: 1,
                blocked: [],
              });
          }),
      )
      .mockResolvedValue({
        ok: true,
        text: '答え',
        costUsd: 0,
        turns: 1,
        blocked: [],
      });
    const service = new TwinService(
      home,
      { onRunEvent: () => {}, onRunState: () => {} },
      { tracker, workspaces: {} as never, agent },
    );
    await service.listTickets(auth);
    await vi.waitFor(() => expect(agent).toHaveBeenCalledTimes(1));

    await expect(service.askTwin('q', [], auth)).resolves.toBeDefined();
    expect(agent).toHaveBeenCalledTimes(2);
    release();
  });
});
