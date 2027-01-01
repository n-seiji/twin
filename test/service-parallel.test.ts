import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DefinitionsStore } from '../src/core/definitions';
import { TwinHome } from '../src/core/home';
import { MAX_PARALLEL_RUNS, TwinService } from '../src/core/service';
import { Tracker } from '../src/core/tracker';
import type { Workspaces } from '../src/core/workspace';
import { startedBetween, stoppedBetween } from '../src/renderer/run-state';
import type { RunEvent, RunState, RunStatus } from '../src/shared/types';

/** runTicket の代わり。チケットごとに、終わらせる手と中止の合図を預かり、テストが好きな順で終わらせる */
const control = vi.hoisted(() => ({
  started: [] as string[],
  locks: [] as unknown[],
  /** 中止の合図を受けても、テストが終わらせるまで動き続ける */
  slowStop: false,
  runs: new Map<
    string,
    {
      finish: (s: string) => void;
      fail: (error: Error) => void;
      signal: AbortSignal;
    }
  >(),
}));
vi.mock('../src/core/orchestrator', async (original) => ({
  ...(await original<typeof import('../src/core/orchestrator')>()),
  runTicket: (
    ref: { repo: string; number: number },
    deps: {
      signal: AbortSignal;
      emit: (e: RunEvent) => void;
      locks?: unknown;
    },
  ) =>
    new Promise<string>((resolve, reject) => {
      const id = `${ref.repo}#${ref.number}`;
      control.started.push(id);
      control.locks.push(deps.locks);
      control.runs.set(id, {
        finish: resolve,
        fail: reject,
        signal: deps.signal,
      });
      deps.signal.addEventListener('abort', () => {
        if (!control.slowStop) resolve('canceled');
      });
      deps.emit({
        ticket: id,
        kind: 'info',
        text: `${id} の実行`,
        at: new Date().toISOString(),
      });
    }),
}));

const auth = { mode: 'subscription' } as const;
const ID = (n: number) => `me/app#${n}`;

let states: RunState[];
let events: RunEvent[];
let comments: { ticket: string; body: string }[];
let home: TwinHome;

function make(trackerOverrides: Record<string, unknown> = {}) {
  home = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-par-')));
  home.ensure();
  home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
  const tracker = {
    viewer: async () => 'me',
    getComments: async () => [],
    comment: async (ref: { number: number }, body: string) => {
      comments.push({ ticket: ID(ref.number), body });
      return { id: comments.length };
    },
    ...trackerOverrides,
  } as unknown as Tracker;
  return new TwinService(
    home,
    {
      onRunEvent: (e) => events.push(e),
      onRunState: (s) => states.push(s),
    },
    { tracker, workspaces: {} as Workspaces },
  );
}

const finish = (n: number, status: RunStatus = 'done') =>
  control.runs.get(ID(n))!.finish(status);
const phases = (s: RunState) =>
  Object.fromEntries(s.active.map((a) => [a.ticket, a.phase]));

beforeEach(() => {
  control.started.length = 0;
  control.locks.length = 0;
  control.runs.clear();
  control.slowStop = false;
  states = [];
  events = [];
  comments = [];
});

describe('TwinService: 複数のチケットを同時に動かす', () => {
  it('開始の印を書けなくても、直したら同じチケットを始められる', async () => {
    const service = make();
    vi.spyOn(home, 'appendJsonl').mockImplementationOnce(() => {
      throw new Error('容量不足');
    });
    await expect(service.runTicket(ID(1), auth)).rejects.toThrow('容量不足');
    expect((await service.runState()).active).toEqual([]);
    await service.runTicket(ID(1), auth);
    expect(control.started).toEqual([ID(1)]);
  });

  it('未定義の YAML エイリアスは警告を残し、既定の定義で実行できる', async () => {
    const service = make();
    fs.writeFileSync(home.file('definitions.yaml'), 'kinds: *missing');
    await service.runTicket(ID(1), auth);
    expect((await service.definitions()).warning).toContain('既定の定義');
    expect(control.started).toEqual([ID(1)]);
    finish(1);
    await vi.waitFor(() => expect(states.at(-1)?.active).toEqual([]));
  });

  it('例外のログも書けないときは元の失敗を知らせ、空いた 1 枠だけ次に渡す', async () => {
    const service = make();
    for (let n = 1; n <= MAX_PARALLEL_RUNS + 2; n++)
      await service.runTicket(ID(n), auth);
    fs.renameSync(home.file('logs'), home.file('logs-off'));
    control.runs.get(ID(1))!.fail(new Error('実行の失敗'));
    await vi.waitFor(() => expect(states.at(-1)?.last[ID(1)]).toBe('failed'));
    expect(events).toContainEqual(
      expect.objectContaining({ kind: 'error', text: '実行の失敗' }),
    );
    expect(control.started).toEqual([1, 2, 3, 4].map(ID));
    await expect(service.runTicket(ID(2), auth)).rejects.toThrow('実行中');
    await service.stopRun(ID(2));
    expect(control.runs.get(ID(2))!.signal.aborted).toBe(true);
    await vi.waitFor(() =>
      expect(control.started).toEqual([1, 2, 3, 4, 5].map(ID)),
    );
  });

  it('2 つのチケットが同時に動き、実行の記録はチケットごとに分かれる', async () => {
    const service = make();
    await service.runTicket(ID(1), auth);
    const state = await service.runTicket(ID(2), auth);
    expect(phases(state)).toEqual({ [ID(1)]: 'running', [ID(2)]: 'running' });
    expect(events.map((e) => [e.ticket, e.text])).toEqual([
      [ID(1), `${ID(1)} の実行`],
      [ID(2), `${ID(2)} の実行`],
    ]);
  });

  it('同じチケットは二重に動かさない（実行中でも、順番待ちでも）', async () => {
    const service = make();
    for (let n = 1; n <= MAX_PARALLEL_RUNS; n++)
      await service.runTicket(ID(n), auth);
    await service.answerTicket(ID(9), '2 で', auth);
    await expect(service.runTicket(ID(1), auth)).rejects.toThrow('実行中');
    await expect(service.runTicket(ID(9), auth)).rejects.toThrow('順番');
    // 断られた答えは、コメントも書かない
    const before = comments.length;
    await expect(service.answerTicket(ID(9), '3 で', auth)).rejects.toThrow();
    expect(comments).toHaveLength(before);
  });

  it('空きが無いときの答えは、すぐ投稿して記録し、順番を待ち、空きが出たら始まる', async () => {
    const service = make();
    for (let n = 1; n <= MAX_PARALLEL_RUNS; n++)
      await service.runTicket(ID(n), auth);
    const state = await service.answerTicket(ID(4), '2 で', auth, undefined);
    expect(phases(state)[ID(4)]).toBe('queued');
    expect(control.started).not.toContain(ID(4));
    expect(comments).toEqual([{ ticket: ID(4), body: '2 で' }]);
    const recorded = home.readJsonl<{ ticket: string; commentId?: number }>(
      'state/answers.jsonl',
    );
    expect(recorded.filter((r) => r.ticket === ID(4))).toHaveLength(2);

    const before = states.length;
    finish(2);
    await vi.waitFor(() => expect(control.started).toContain(ID(4)));
    expect(states.slice(before)).toHaveLength(1);
    expect(phases(states.at(-1)!)).toEqual({
      [ID(1)]: 'running',
      [ID(3)]: 'running',
      [ID(4)]: 'running',
    });
    expect(states.at(-1)!.last).toEqual({ [ID(2)]: 'done' });
  });

  it('後続がなくても、終了通知による一覧の読み直しは 1 回だけ', async () => {
    const reads: string[] = [];
    const tracker = new Tracker(async (_, endpoint) => {
      reads.push(endpoint);
      if (endpoint.includes('/contents/WORKFLOW.md'))
        throw new Error('HTTP 404');
      return [];
    });
    const service = make({
      listTickets: tracker.listTickets.bind(tracker),
      getFileWithSha: tracker.getFileWithSha.bind(tracker),
    });
    await service.runTicket(ID(1), auth);
    const before = states.length;
    finish(1);
    await vi.waitFor(() => expect(states.at(-1)?.last[ID(1)]).toBe('done'));
    await Promise.all(states.slice(before).map(() => service.listTickets()));
    expect(reads).toHaveLength(3);
    expect(reads).toEqual(
      expect.arrayContaining([
        expect.stringContaining('state=open'),
        expect.stringContaining('state=closed'),
        expect.stringContaining('/contents/WORKFLOW.md'),
      ]),
    );
  });

  it('同じ課題をすぐ再開しても、画面に停止と次の開始が別々に届く', async () => {
    const service = make();
    const first = await service.runTicket(ID(1), auth);
    finish(1, 'waiting_ci');
    await vi.waitFor(() =>
      expect(states.at(-1)?.last[ID(1)]).toBe('waiting_ci'),
    );
    await service.runTicket(ID(1), auth);
    expect(states).toHaveLength(3);
    const [, stopped, restarted] = states;
    expect(stoppedBetween(first, stopped)).toEqual([ID(1)]);
    expect(startedBetween(stopped, restarted)).toEqual([ID(1)]);
    expect(stopped.active).toEqual([]);
    expect(restarted.active).toEqual(first.active);
  });

  it('順番待ちの開始が続けて投げても枠を次に渡し、最後の状態に終了と失敗を残す', async () => {
    const service = make();
    for (let n = 1; n <= 6; n++) await service.runTicket(ID(n), auth);
    const fail = () => {
      throw new Error('実行の準備に失敗');
    };
    const spy = vi
      .spyOn(DefinitionsStore.prototype, 'state')
      .mockImplementationOnce(fail)
      .mockImplementationOnce(fail);
    try {
      finish(1);
      await vi.waitFor(() => expect(control.started).toContain(ID(6)));
      expect(states.at(-1)).toEqual({
        active: [2, 3, 6].map((n) => ({ ticket: ID(n), phase: 'running' })),
        last: { [ID(1)]: 'done', [ID(4)]: 'failed', [ID(5)]: 'failed' },
      });
      expect(
        events.filter((e) => e.kind === 'error').map((e) => [e.ticket, e.text]),
      ).toEqual([4, 5].map((n) => [ID(n), '実行の準備に失敗']));
      await service.runTicket(ID(4), auth);
    } finally {
      spy.mockRestore();
    }
  });

  it('失敗を画面に知らせられなくても、理由をログに残し、枠を返して次を始める', async () => {
    const service = make();
    for (let n = 1; n <= 5; n++) await service.runTicket(ID(n), auth);
    const logged = vi.spyOn(console, 'error').mockReturnValue(undefined);
    const push = vi.spyOn(events, 'push').mockImplementationOnce(() => {
      throw new Error('画面が無い');
    });
    const state = vi
      .spyOn(DefinitionsStore.prototype, 'state')
      .mockImplementationOnce(() => {
        throw new Error('実行の準備に失敗');
      });
    try {
      finish(1);
      await vi.waitFor(() => expect(control.started).toContain(ID(5)));
      expect(states.at(-1)?.last[ID(4)]).toBe('failed');
      expect(logged).toHaveBeenCalledOnce();
      expect((await service.runLog(ID(4))).at(-1)?.text).toBe(
        '実行の準備に失敗',
      );
    } finally {
      for (const spy of [logged, push, state]) spy.mockRestore();
    }
  });

  it('順番待ちは、並んだ順に始まる', async () => {
    const service = make();
    for (let n = 1; n <= MAX_PARALLEL_RUNS; n++)
      await service.runTicket(ID(n), auth);
    await service.runTicket(ID(4), auth);
    await service.runTicket(ID(5), auth);
    finish(1);
    await vi.waitFor(() => expect(control.started).toContain(ID(4)));
    expect(control.started).not.toContain(ID(5));
    finish(3);
    await vi.waitFor(() => expect(control.started).toContain(ID(5)));
  });

  it('止めるのは、そのチケットだけ', async () => {
    const service = make();
    await service.runTicket(ID(1), auth);
    await service.runTicket(ID(2), auth);
    const state = await service.stopRun(ID(2));
    expect(control.runs.get(ID(2))!.signal.aborted).toBe(true);
    expect(control.runs.get(ID(1))!.signal.aborted).toBe(false);
    await vi.waitFor(() =>
      expect(states.at(-1)!.last).toEqual({ [ID(2)]: 'canceled' }),
    );
    expect(phases(state)[ID(1)]).toBe('running');
    expect(phases(states.at(-1)!)).toEqual({ [ID(1)]: 'running' });
  });

  it('止めた実行が終わるまでは枠を返さず、同じチケットも次のチケットも始めない', async () => {
    control.slowStop = true;
    const service = make();
    for (let n = 1; n <= MAX_PARALLEL_RUNS + 1; n++)
      await service.runTicket(ID(n), auth);
    await service.stopRun(ID(1));
    await service.stopRun(ID(1));
    await expect(service.runTicket(ID(1), auth)).rejects.toThrow(
      'すでに実行中',
    );
    expect(control.started).toHaveLength(MAX_PARALLEL_RUNS);
    finish(1, 'canceled');
    await vi.waitFor(() =>
      expect(control.started.at(-1)).toBe(ID(MAX_PARALLEL_RUNS + 1)),
    );
  });

  it('順番待ちのものは、止めると名簿から外れる。送った返答は GitHub に残り、続きを進めると拾われる', async () => {
    const service = make();
    for (let n = 1; n <= MAX_PARALLEL_RUNS; n++)
      await service.runTicket(ID(n), auth);
    await service.answerTicket(ID(4), '2 で', auth);
    const state = await service.stopRun(ID(4));
    expect(phases(state)[ID(4)]).toBeUndefined();
    expect(state.last[ID(4)]).toBe('canceled');
    expect(comments).toHaveLength(1);
    // 外れたものは、空きが出ても始まらない
    finish(1);
    await new Promise((r) => setTimeout(r, 10));
    expect(control.started).not.toContain(ID(4));
    expect(phases(states.at(-1)!)).toEqual({
      [ID(2)]: 'running',
      [ID(3)]: 'running',
    });
    // 返答は消えていないので、同じチケットをあとから始められる
    await service.runTicket(ID(4), auth);
    await vi.waitFor(() => expect(control.started).toContain(ID(4)));
  });

  it('知らないチケットを止めても、何も起きない', async () => {
    const service = make();
    await service.runTicket(ID(1), auth);
    expect(phases(await service.stopRun(ID(7)))).toEqual({
      [ID(1)]: 'running',
    });
  });

  it('種類は、動いているチケットと順番待ちのチケットだけ変えられない', async () => {
    const service = make();
    for (let n = 1; n <= MAX_PARALLEL_RUNS; n++)
      await service.runTicket(ID(n), auth);
    await service.runTicket(ID(4), auth);
    await expect(service.setTicketKind(ID(4), 'feature')).rejects.toThrow(
      '順番待ち',
    );
  });

  it('順番待ちのチケットも、閉じることと任せるのをやめることはできない', async () => {
    const service = make();
    for (let n = 1; n <= MAX_PARALLEL_RUNS; n++)
      await service.runTicket(ID(n), auth);
    await service.runTicket(ID(4), auth);
    await expect(service.closeTicket(ID(4), 'completed')).rejects.toThrow(
      '順番待ち',
    );
    await expect(service.releaseTicket(ID(4))).rejects.toThrow('順番待ち');
  });
});

describe('TwinService: 準備の途中で止める', () => {
  const gate = () => {
    let open!: () => void;
    const promise = new Promise<void>((r) => (open = r));
    return { promise, open };
  };

  it('返答の投稿の途中で止めても枠は残り、同じチケットは二重に取れず、投稿が終わったら始めずに枠を返す', async () => {
    const posting = gate();
    const posted = gate();
    const service = make({
      comment: async () => {
        posting.open();
        await posted.promise;
        return { id: 1 };
      },
    });
    const answering = service.answerTicket(ID(1), '2 で', auth);
    await posting.promise;
    await service.stopRun(ID(1));
    expect(control.started).toEqual([]);
    await expect(service.runTicket(ID(1), auth)).rejects.toThrow('実行中');
    posted.open();
    const state = await answering;
    expect(control.started).toEqual([]);
    expect(phases(state)).toEqual({});
    expect(states.at(-1)).toMatchObject({
      active: [],
      last: { [ID(1)]: 'canceled' },
    });
    // 枠が返ったあとは、また始められる
    await service.runTicket(ID(1), auth);
    expect(control.started).toEqual([ID(1)]);
  });

  it('返答の投稿が失敗したら、枠を返したことを画面へ知らせる', async () => {
    const service = make({
      comment: async () => {
        throw new Error('投稿できない');
      },
    });
    await expect(service.answerTicket(ID(1), '2 で', auth)).rejects.toThrow(
      '投稿できない',
    );
    expect(states.at(-1)?.active).toEqual([]);
  });

  it('枠を取る前に止められていた返答は、コメントを書かない', async () => {
    const reading = gate();
    const read = gate();
    const service = make({
      getComments: async () => {
        reading.open();
        await read.promise;
        return [];
      },
    });
    const answering = expect(
      service.answerTicket(ID(1), '2 で', auth),
    ).rejects.toThrow('返答は投稿していません');
    await reading.promise;
    await service.stopRun(ID(1));
    read.open();
    await answering;
    expect(comments).toEqual([]);
    expect(control.started).toEqual([]);
    expect(states.at(-1)).toMatchObject({
      active: [],
      last: { [ID(1)]: 'canceled' },
    });
  });
});

describe('TwinService: 共有の鍵', () => {
  it('どのチケットの実行にも、同じ鍵を渡す', async () => {
    const service = make();
    await service.runTicket(ID(1), auth);
    await service.runTicket(ID(2), auth);
    expect(control.locks).toHaveLength(2);
    expect(control.locks[0]).toBeDefined();
    expect(control.locks[0]).toBe(control.locks[1]);
  });
});
