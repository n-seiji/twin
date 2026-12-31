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

const newService = () =>
  new TwinService(
    home,
    { onRunEvent: (e) => events.push(e), onRunState: () => {} },
    {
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
