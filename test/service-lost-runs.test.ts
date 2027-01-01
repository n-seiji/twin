import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as orchestrator from '../src/core/orchestrator';
import { TwinHome } from '../src/core/home';
import { MAX_PARALLEL_RUNS, TwinService } from '../src/core/service';
import type { Tracker } from '../src/core/tracker';
import type { Workspaces } from '../src/core/workspace';
import type { RunEvent, Ticket } from '../src/shared/types';

/** runTicket の代わり。チケットごとに、終わらせる手と中止の合図を預かる */
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: () => {
    throw new Error('本物のモデルは禁止');
  },
}));
const control = vi.hoisted(() => ({
  started: [] as string[],
  runs: new Map<string, { finish: (s: string) => void; signal: AbortSignal }>(),
}));
vi.mock('../src/core/orchestrator', async (original) => ({
  ...(await original<typeof import('../src/core/orchestrator')>()),
  runTicket: (
    ref: { repo: string; number: number },
    deps: { signal: AbortSignal },
  ) =>
    new Promise<string>((resolve) => {
      const id = `${ref.repo}#${ref.number}`;
      control.started.push(id);
      control.runs.set(id, { finish: resolve, signal: deps.signal });
      deps.signal.addEventListener('abort', () => resolve('canceled'));
    }),
}));

const auth = { mode: 'subscription' } as const;
const ID = (n: number) => `me/app#${n}`;
const ESCALATION = 55;

let home: TwinHome;
let events: RunEvent[];
let listed: Ticket[];
let comments: unknown[];
let postComment: () => Promise<{ id: number }>;

const ticket = (n: number, over: Partial<Ticket> = {}): Ticket =>
  ({
    id: ID(n),
    repo: 'me/app',
    number: n,
    title: `課題${n}`,
    state: 'open',
    stage: 'implementation',
    kind: 'feature',
    route: [],
    labels: [],
    needsHuman: true,
    updatedAt: '2026-12-01T00:00:00Z',
    ...over,
  }) as Ticket;

const newService = (onRunState: () => void = () => {}) =>
  new TwinService(
    home,
    { onRunEvent: (e) => events.push(e), onRunState },
    {
      agent: async () => ({
        ok: true,
        text: '[]',
        costUsd: 0,
        turns: 1,
        blocked: [],
      }),
      tracker: {
        viewer: async () => 'me',
        listTickets: async () => listed,
        getTicket: async () => listed[0],
        getComments: async () => comments,
        listPullRequests: async () => ({ pullRequests: [], errors: [] }),
        comment: () => postComment(),
      } as unknown as Tracker,
      workspaces: {} as Workspaces,
    },
  );

/** 相談に答えを投稿済みで、実行がまだ読んでいない状態の記録 */
const seedAnswered = (
  n = 1,
  consultation = ESCALATION,
  { started = true } = {},
) => {
  home.appendJsonl('state/consultations.jsonl', {
    ticket: ID(n),
    commentId: consultation,
    reason: 'agent',
  });
  home.appendJsonl('state/answers.jsonl', {
    ticket: ID(n),
    pendingId: 'p',
    commentId: 900,
    consultationCommentId: consultation,
  });
  // 新しいコードの返答の投稿が、投稿のあとに残す証拠。無いもの（更新前の答え）は自動で始めない
  if (started)
    home.appendJsonl('state/answer-marks.jsonl', {
      ticket: ID(n),
      kind: 'started',
      consultationCommentId: consultation,
    });
};
const escalationComment = (id = ESCALATION) => ({
  id,
  author: 'me',
  byTwin: true,
  body: '',
  marker: { kind: 'escalation', attrs: { reason: 'agent' } },
  createdAt: '2026-12-01T00:00:01Z',
});
const marks = () =>
  home.readJsonl<Record<string, unknown>>('state/answer-marks.jsonl');
const settle = () => new Promise((r) => setTimeout(r, 10));

beforeEach(() => {
  home = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-lost-')));
  home.ensure();
  home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
  control.started.length = 0;
  control.runs.clear();
  events = [];
  listed = [ticket(1)];
  comments = [];
  postComment = async () => ({ id: 900 });
});

describe('TwinService: 答えを付けて返す', () => {
  it('一覧と詳細のチケットに、答えを投稿済みの相談の id を付ける', async () => {
    seedAnswered();
    const service = newService();
    expect((await service.listTickets())[0]?.answeredConsultation).toBe(
      ESCALATION,
    );
    expect((await service.getTicket(ID(1))).ticket.answeredConsultation).toBe(
      ESCALATION,
    );
  });

  it('実行が読んだ答えは付けない', async () => {
    seedAnswered();
    home.appendJsonl('state/answer-marks.jsonl', {
      ticket: ID(1),
      kind: 'consumed',
      consultationCommentId: ESCALATION,
    });
    const service = newService();
    expect(
      (await service.listTickets())[0]?.answeredConsultation,
    ).toBeUndefined();
    expect(
      (await service.getTicket(ID(1))).ticket.answeredConsultation,
    ).toBeUndefined();
  });
});

describe('TwinService: 失われた実行を、本人の手を借りずに始め直す', () => {
  it('答えを投稿済みで動いていないチケットは、一覧を読むと始まる（資格情報があるとき）', async () => {
    seedAnswered();
    const service = newService();
    await service.listTickets(auth);
    expect(control.started).toEqual([ID(1)]);
    expect((await service.runState()).active).toEqual([
      { ticket: ID(1), phase: 'running' },
    ]);
  });

  it('自動再開を始められなかったとき、最後に失敗の理由が残る', async () => {
    seedAnswered();
    const service = newService();
    const run = vi
      .spyOn(orchestrator, 'runTicket')
      .mockImplementationOnce(() => {
        throw new Error('開始できません');
      });
    try {
      await service.listTickets(auth);
      expect((await service.runState()).last[ID(1)]).toBe('failed');
      expect(events.at(-1)).toMatchObject({
        ticket: ID(1),
        kind: 'error',
        text: '開始できません',
      });
      expect((await service.runLog(ID(1))).at(-1)?.text).toBe('開始できません');
    } finally {
      run.mockRestore();
    }
  });

  it('設定が壊れている間は自動再開せず、直せば再開でき、再度壊れても中止できる', async () => {
    seedAnswered();
    const service = newService();
    const file = home.file('config.yaml');
    const original = fs.readFileSync(file);
    fs.writeFileSync(file, '[');
    await expect(service.listTickets(auth)).rejects.toThrow('config.yaml');
    expect(control.started).toEqual([]);
    fs.writeFileSync(file, original);
    await service.listTickets(auth);
    expect(control.started).toEqual([ID(1)]);
    fs.writeFileSync(file, '[');
    await service.stopRun(ID(1));
    expect(control.runs.get(ID(1))!.signal.aborted).toBe(true);
  });

  it('資格情報が無ければ、何もしない', async () => {
    seedAnswered();
    await newService().listTickets();
    expect(control.started).toEqual([]);
  });

  it('同じ相談への自動の始め直しは、アプリを開いているあいだに 1 回だけ（死に続ける実行を、60 秒ごとに始めない）', async () => {
    seedAnswered();
    const service = newService();
    await service.listTickets(auth);
    control.runs.get(ID(1))!.finish('failed');
    await settle();
    await service.listTickets(auth);
    await service.listTickets(auth);
    expect(control.started).toEqual([ID(1)]);
    // 始め直しが終わっても答えは読まれていないので、止まっているものとして残る
    expect((await service.listTickets(auth))[0]?.answeredConsultation).toBe(
      ESCALATION,
    );
  });

  it('アプリを開き直せば（新しい 1 回）、もう一度始める', async () => {
    seedAnswered();
    await newService().listTickets(auth);
    control.runs.get(ID(1))!.finish('failed');
    await settle();
    await newService().listTickets(auth);
    expect(control.started).toEqual([ID(1), ID(1)]);
  });

  it('実行が答えを読んだあと（consumed）は、始め直さない', async () => {
    seedAnswered();
    home.appendJsonl('state/answer-marks.jsonl', {
      ticket: ID(1),
      kind: 'consumed',
      consultationCommentId: ESCALATION,
    });
    await newService().listTickets(auth);
    expect(control.started).toEqual([]);
  });

  it('本人が止めたものは、アプリを開き直しても始め直さない', async () => {
    seedAnswered();
    const first = newService();
    await first.listTickets(auth);
    await first.stopRun(ID(1));
    await settle();
    await newService().listTickets(auth);
    expect(control.started).toEqual([ID(1)]);
  });

  it('本人が手で「続きを進める」を押した実行は、死んでも自動で始め直さない（手で始めたものに、返答を読むまでの証拠は無い）', async () => {
    seedAnswered();
    const first = newService();
    await first.listTickets(auth);
    await first.stopRun(ID(1));
    await settle();
    await first.runTicket(ID(1), auth);
    control.runs.get(ID(1))!.finish('failed');
    await settle();
    await newService().listTickets(auth);
    expect(control.started).toEqual([ID(1), ID(1)]);
  });

  it('動いている、または順番を待っているチケットは、二重に始めない', async () => {
    seedAnswered();
    const service = newService();
    await service.runTicket(ID(1), auth);
    await service.listTickets(auth);
    expect(control.started).toEqual([ID(1)]);
  });

  it('空きが無ければ、通常の始め方のとおり順番を待つ', async () => {
    const service = newService();
    for (let n = 2; n <= MAX_PARALLEL_RUNS + 1; n++)
      await service.runTicket(ID(n), auth);
    seedAnswered();
    await service.listTickets(auth);
    expect((await service.runState()).active.at(-1)).toEqual({
      ticket: ID(1),
      phase: 'queued',
    });
  });

  it('始められなくても一覧は返し、理由を記録に残す', async () => {
    listed = [ticket(1, { repo: 'other/repo', id: 'other/repo#1' })];
    home.appendJsonl('state/consultations.jsonl', {
      ticket: 'other/repo#1',
      commentId: ESCALATION,
      reason: 'agent',
    });
    home.appendJsonl('state/answers.jsonl', {
      ticket: 'other/repo#1',
      commentId: 900,
      consultationCommentId: ESCALATION,
    });
    const service = newService();
    await expect(service.listTickets(auth)).resolves.toHaveLength(1);
    expect(control.started).toEqual([]);
    expect(events.some((e) => e.text.includes('始め直せません'))).toBe(true);
  });
});

describe('止めた後の一覧更新', () => {
  beforeEach(() => {
    comments = [escalationComment()];
    home.appendJsonl('state/consultations.jsonl', {
      ticket: ID(1),
      commentId: ESCALATION,
      reason: 'agent',
    });
  });

  const failMarks = () => {
    const append = home.appendJsonl.bind(home);
    return vi.spyOn(home, 'appendJsonl').mockImplementation((file, ...args) => {
      if (file === 'state/answer-marks.jsonl') throw new Error('容量不足');
      append(file, ...args);
    });
  };

  it.each(['waiting_ci', 'waiting_mergeable'])(
    '実行が %s を返して結果を受け取る前に停止したら中止になる',
    async (status) => {
      const service = newService();
      await service.runTicket(ID(1), auth);
      control.runs.get(ID(1))!.finish(status);
      await service.stopRun(ID(1));
      await settle();
      expect((await service.runState()).last[ID(1)]).toBe('canceled');
    },
  );
  it.each(['answers', 'started'])(
    '投稿後の %s の保存失敗で古い開始記録が残っても再開しない',
    async (failure) => {
      seedAnswered();
      const service = newService();
      const append = home.appendJsonl.bind(home);
      const spy = vi
        .spyOn(home, 'appendJsonl')
        .mockImplementation((file, row, ...args) => {
          if (
            file === 'state/answer-marks.jsonl' ||
            (failure === 'answers' &&
              file === 'state/answers.jsonl' &&
              (row as { commentId?: number }).commentId)
          )
            throw new Error('容量不足');
          append(file, row, ...args);
        });
      await service.answerTicket(ID(1), '2 で', auth);
      spy.mockRestore();
      control.runs.get(ID(1))?.finish('failed');
      await settle();
      await service.listTickets(auth);
      expect(control.started).toHaveLength(failure === 'answers' ? 0 : 1);
    },
  );
  it.each(['waiting_ci', 'waiting_mergeable'] as const)(
    '実行のない %s も停止する',
    async (status) => {
      const s = newService();
      await s.runTicket(ID(1), auth);
      control.runs.get(ID(1))!.finish(status);
      await settle();
      expect((await s.runState()).last[ID(1)]).toBe(status);
      await s.stopRun(ID(1));
      expect((await s.runState()).last[ID(1)]).toBe('canceled');
    },
  );
  it('投稿中に止めて投稿が失敗しても前の CI 待ちに戻らない', async () => {
    const s = newService();
    await s.runTicket(ID(1), auth);
    control.runs.get(ID(1))!.finish('waiting_ci');
    await settle();
    const started = Promise.withResolvers<void>(),
      posted = Promise.withResolvers<{ id: number }>();
    postComment = () => {
      started.resolve();
      return posted.promise;
    };
    const answer = s.answerTicket(ID(1), 'x', auth);
    await started.promise;
    await s.stopRun(ID(1));
    posted.reject(new Error('500'));
    await expect(answer).rejects.toThrow('500');
    expect((await s.runState()).last[ID(1)]).toBe('canceled');
  });
  it('手動の実行で停止記録を書けなくても再起動の警告は出さない', async () => {
    const s = newService();
    await s.runTicket(ID(1), auth);
    const spy = failMarks();
    const message = await s.stopRun(ID(1)).then(
      () => '',
      (e: Error) => e.message,
    );
    spy.mockRestore();
    expect(message).toContain('容量不足');
    expect(message).not.toContain('再起動');
  });
  it('返答の投稿後に記録できなくても再送させない', async () => {
    const s = newService();
    const append = home.appendJsonl.bind(home);
    const spy = vi
      .spyOn(home, 'appendJsonl')
      .mockImplementation((name, row, ...args) => {
        if (
          name === 'state/answers.jsonl' &&
          (row as { commentId?: number }).commentId
        )
          throw new Error('容量不足');
        append(name, row, ...args);
      });
    await s.answerTicket(ID(1), '2 で', auth);
    spy.mockRestore();
    expect(
      events.some(
        (e) => e.text.includes('再送は不要') && e.text.includes('続きを進める'),
      ),
    ).toBe(true);
    expect(
      (await newService().listTickets(auth))[0]?.answeredConsultation,
    ).toBe(ESCALATION);
    expect(control.started).toEqual([]);
    expect((await s.listTickets(auth))[0]?.answeredConsultation).toBe(
      ESCALATION,
    );
  });
  it('停止後に手で始めたら、その後に届いた別の相談の開始記録は有効になる', async () => {
    seedAnswered();
    const service = newService();
    await service.stopRun(ID(1));
    await service.runTicket(ID(1), auth);
    control.runs.get(ID(1))!.finish('failed');
    await settle();
    await service.listTickets(auth);
    expect(control.started).toEqual([ID(1)]);
    seedAnswered(1, ESCALATION + 1);
    await service.listTickets(auth);
    expect(control.started).toEqual([ID(1), ID(1)]);
  });

  it('停止後に新しい相談に答えたら、未読のまま終わっても一度は始め直す', async () => {
    seedAnswered();
    const service = newService();
    await service.stopRun(ID(1));
    const next = ESCALATION + 1;
    home.appendJsonl('state/consultations.jsonl', {
      ticket: ID(1),
      commentId: next,
      reason: 'agent',
    });
    comments.push(escalationComment(next));
    await service.answerTicket(ID(1), '2 で', auth, next);
    control.runs.get(ID(1))!.finish('failed');
    await settle();
    await service.listTickets(auth);
    expect(control.started).toEqual([ID(1), ID(1)]);
  });

  it('順番から外した通知が失敗しても停止を保存し、この起動中も始め直さない', async () => {
    const notify = vi.fn();
    const service = newService(notify);
    for (let n = 2; n <= MAX_PARALLEL_RUNS + 1; n++)
      await service.runTicket(ID(n), auth);
    await service.answerTicket(ID(1), '2 で', auth);
    notify.mockImplementationOnce(() => {
      throw new Error('画面');
    });
    await service.stopRun(ID(1));
    expect(marks().at(-1)?.kind).toBe('stopped');
    seedAnswered();
    await service.listTickets(auth);
    expect(
      (await service.runState()).active.some((a) => a.ticket === ID(1)),
    ).toBe(false);
  });

  it('マージの返答を投稿中に止めたら、投稿完了後も再起動後も手で押すまで動かない', async () => {
    const posting = Promise.withResolvers<void>();
    const posted = Promise.withResolvers<{ id: number }>();
    postComment = () => {
      posting.resolve();
      return posted.promise;
    };
    const service = newService();
    const answer = service.answerTicket(ID(1), '1. マージする', auth);
    await posting.promise;
    await service.stopRun(ID(1));
    posted.resolve({ id: 900 });
    await answer;
    expect((await service.listTickets(auth))[0]?.answeredConsultation).toBe(
      ESCALATION,
    );
    await newService().listTickets(auth);
    expect(control.started).toEqual([]);
    expect(marks().at(-1)?.kind).toBe('stopped');
    await service.runTicket(ID(1), auth);
    expect(control.started).toEqual([ID(1)]);
  });

  it('投稿前の準備中に止めると、前の開始記録があっても再開しない', async () => {
    seedAnswered();
    const service = newService();
    const post = vi.fn(postComment);
    postComment = post;
    const answer = expect(
      service.answerTicket(ID(1), '2 で', auth),
    ).rejects.toThrow('返答は投稿していません');
    await service.stopRun(ID(1));
    await answer;
    await service.listTickets(auth);
    expect(post).not.toHaveBeenCalled();
    expect(control.started).toEqual([]);
    await service.runTicket(ID(1), auth);
    expect(control.started).toEqual([ID(1)]);
  });

  it.each(['実行中', '順番待ち', '自動再開直前'])(
    '%s に停止の記録だけ失敗してもこの起動では再開しない',
    async (phase) => {
      const service = newService();
      if (phase === '順番待ち')
        for (let n = 2; n <= MAX_PARALLEL_RUNS + 1; n++)
          await service.runTicket(ID(n), auth);
      if (phase === '自動再開直前') seedAnswered();
      else await service.answerTicket(ID(1), '2 で', auth);
      const started = [...control.started];
      const failure = failMarks();
      const reason = await service
        .stopRun(ID(1))
        .catch((error: Error) => error.message);
      failure.mockRestore();
      if (phase === '実行中')
        expect(control.runs.get(ID(1))?.signal.aborted).toBe(true);
      await vi.waitFor(async () =>
        expect(
          (await service.runState()).active.some((a) => a.ticket === ID(1)),
        ).toBe(false),
      );
      await service.listTickets(auth);
      expect(control.started).toEqual(started);
      expect(
        (await service.runState()).active.some((a) => a.ticket === ID(1)),
      ).toBe(false);
      expect(reason).toMatch(/再起動.*容量不足/);
      if (phase === '順番待ち') {
        control.runs.get(ID(2))!.finish('done');
        await vi.waitFor(async () =>
          expect((await service.runState()).active).toHaveLength(
            MAX_PARALLEL_RUNS - 1,
          ),
        );
        expect(control.started).toEqual(started);
      }
      const reopened = newService();
      await reopened.listTickets(auth);
      expect(control.started).toEqual([...started, ID(1)]);
      await reopened.stopRun(ID(1));
      await vi.waitFor(async () =>
        expect((await reopened.runState()).active).toEqual([]),
      );
      await reopened.runTicket(ID(1), auth);
      expect(control.started).toEqual([...started, ID(1), ID(1)]);
    },
  );

  it('一覧取得中で自動再開の直前でも止めれば、再起動後も本人が押すまで動かない', async () => {
    seedAnswered();
    const service = newService();
    const listing = service.listTickets(auth);
    await service.stopRun(ID(1));
    await listing;
    await newService().listTickets(auth);
    expect(control.started).toEqual([]);
    await service.runTicket(ID(1), auth);
    expect(control.started).toEqual([ID(1)]);
  });

  it('投稿後の開始記録を書けなくても投稿は成功し、古い印から二重に再開しない', async () => {
    seedAnswered();
    const post = vi.fn(postComment);
    postComment = post;
    const service = newService();
    const failure = failMarks();
    fs.renameSync(home.file('logs'), home.file('logs-off'));
    await service.answerTicket(ID(1), '2 で', auth);
    failure.mockRestore();
    expect(post).toHaveBeenCalledTimes(1);
    expect(
      events.some(
        (e) => e.text.includes('投稿') && e.text.includes('容量不足'),
      ),
    ).toBe(true);
    await service.listTickets(auth);
    control.runs.get(ID(1))!.finish('failed');
    await vi.waitFor(async () =>
      expect((await service.runState()).active).toEqual([]),
    );
    await service.listTickets(auth);
    expect(control.started).toEqual([ID(1)]);
  });

  it('自動再開のログが書けなくても一覧と残りの課題を返す', async () => {
    listed = [ticket(1), ticket(2)];
    seedAnswered(1);
    seedAnswered(2);
    const service = newService();
    fs.renameSync(home.file('logs'), home.file('logs-off'));
    await expect(service.listTickets(auth)).resolves.toHaveLength(2);
    expect(control.started).toEqual([ID(1), ID(2)]);
  });
});

describe('TwinService.stopRun の記録', () => {
  it('順番待ちを外すと、そのとき答えていた相談の id つきで止めた記録を残す', async () => {
    const service = newService();
    for (let n = 2; n <= MAX_PARALLEL_RUNS + 1; n++)
      await service.runTicket(ID(n), auth);
    comments = [
      {
        id: ESCALATION,
        author: 'me',
        byTwin: true,
        body: '',
        marker: { kind: 'escalation', attrs: { reason: 'agent' } },
        createdAt: '2026-12-01T00:00:01Z',
      },
    ];
    home.appendJsonl('state/consultations.jsonl', {
      ticket: ID(1),
      commentId: ESCALATION,
      reason: 'agent',
    });
    await service.answerTicket(ID(1), '2 で', auth);
    await service.stopRun(ID(1));
    expect(marks().filter((m) => m.ticket === ID(1))).toEqual([
      expect.objectContaining({ kind: 'started' }),
      expect.objectContaining({
        kind: 'stopped',
        consultationCommentId: ESCALATION,
      }),
    ]);
  });

  it('動いている実行を止めても、止めた記録を残す', async () => {
    const service = newService();
    await service.runTicket(ID(1), auth);
    await service.stopRun(ID(1));
    expect(marks().map((m) => m.kind)).toEqual(['started', 'stopped']);
  });

  it('返答が読まれた後に停止が届いても、過去の相談を止めたことにはしない', async () => {
    seedAnswered();
    home.appendJsonl('state/answer-marks.jsonl', {
      ticket: ID(1),
      kind: 'consumed',
      consultationCommentId: ESCALATION,
    });
    await newService().stopRun(ID(1));
    expect(marks().map((m) => m.kind)).toEqual(['started', 'consumed']);
  });

  it('動いていないチケットを止めても、何も書かない', async () => {
    await newService().stopRun(ID(1));
    expect(marks()).toEqual([]);
  });
});

describe('自動の始め直しの証拠（更新前の答えを、勝手に動かさない）', () => {
  it('記録（answer-marks）が何も無い答えは、始めずに、答え済みで止まっているものとして返す', async () => {
    seedAnswered(1, ESCALATION, { started: false });
    const service = newService();
    const tickets = await service.listTickets(auth);
    expect(control.started).toEqual([]);
    expect(tickets[0]?.answeredConsultation).toBe(ESCALATION);
  });

  it('その相談の id つきの started があれば始める', async () => {
    seedAnswered();
    await newService().listTickets(auth);
    expect(control.started).toEqual([ID(1)]);
  });

  it('別の相談の id の started しか無ければ始めない', async () => {
    seedAnswered(1, ESCALATION, { started: false });
    home.appendJsonl('state/answer-marks.jsonl', {
      ticket: ID(1),
      kind: 'started',
      consultationCommentId: ESCALATION + 1,
    });
    await newService().listTickets(auth);
    expect(control.started).toEqual([]);
  });

  it('相談の id が無い started（手で始めた実行）しか無ければ始めない', async () => {
    seedAnswered(1, ESCALATION, { started: false });
    home.appendJsonl('state/answer-marks.jsonl', {
      ticket: ID(1),
      kind: 'started',
    });
    await newService().listTickets(auth);
    expect(control.started).toEqual([]);
  });

  it.each([
    ['閉じたチケット', { state: 'closed' as const }],
    ['完了の駅のチケット', { stage: 'done' as const }],
  ])('%s は、証拠があっても始めない', async (_, over) => {
    seedAnswered();
    listed = [ticket(1, over)];
    await newService().listTickets(auth);
    expect(control.started).toEqual([]);
  });

  it('自動で始めた実行を止めると、止めた記録に相談の id が付く', async () => {
    seedAnswered();
    const service = newService();
    await service.listTickets(auth);
    await service.stopRun(ID(1));
    expect(marks().at(-1)).toEqual(
      expect.objectContaining({
        kind: 'stopped',
        consultationCommentId: ESCALATION,
      }),
    );
  });
});

describe('TwinService.answerTicket の started の記録', () => {
  beforeEach(() => {
    comments = [escalationComment()];
    home.appendJsonl('state/consultations.jsonl', {
      ticket: ID(1),
      commentId: ESCALATION,
      reason: 'agent',
    });
  });

  it('投稿できたあとに、相談の id つきで書く', async () => {
    await newService().answerTicket(ID(1), '2 で', auth);
    expect(marks()).toEqual([
      expect.objectContaining({
        kind: 'started',
        consultationCommentId: ESCALATION,
      }),
    ]);
  });

  it('投稿で落ちたら started を書かない。前の stopped も取り消さない', async () => {
    home.appendJsonl('state/answer-marks.jsonl', {
      ticket: ID(1),
      kind: 'stopped',
    });
    postComment = async () => {
      throw new Error('GitHub に書けません');
    };
    await expect(
      newService().answerTicket(ID(1), '2 で', auth),
    ).rejects.toThrow('GitHub に書けません');
    expect(marks().map((m) => m.kind)).toEqual(['stopped']);
  });

  it('確認が古いなどの検証で断られても、started を書かない', async () => {
    await expect(
      newService().answerTicket(ID(1), '2 で', auth, ESCALATION - 1),
    ).rejects.toThrow();
    expect(marks()).toEqual([]);
  });

  it('答えを投稿してから実行が始まるまでの間に一覧を読んでも、二重に始めない', async () => {
    const service = newService();
    const answering = service.answerTicket(ID(1), '2 で', auth);
    await service.listTickets(auth);
    await answering;
    await service.listTickets(auth);
    expect(control.started).toEqual([ID(1)]);
  });
});
