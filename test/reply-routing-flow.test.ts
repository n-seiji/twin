import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunOptions, AgentRunResult } from '../src/core/agent';
import { createDenialRecorder } from '../src/core/guard';
import { TwinHome } from '../src/core/home';
import { runTicket } from '../src/core/orchestrator';
import { parseEscalation } from '../src/shared/escalation';
import { TwinService } from '../src/core/service';
import { Tracker } from '../src/core/tracker';
import type { RunState } from '../src/shared/types';
import {
  advance,
  fakeExec,
  fakeGitHub,
  fakeWorkspaces,
  scriptedAgent,
} from './helpers';

/**
 * 本物の確認（ガードが止めた操作の許可の相談。core の記録つき）に対して、振り分けを通し、
 * 返ってきた返答を answerTicket に渡す。振り分けが返すものを、answerTicket が今のまま受け付けることの確認
 */

let home: TwinHome;
let workspace: string;
const workspaces = fakeWorkspaces(() => workspace);
const auth = { mode: 'subscription' } as const;
const ID = 'me/app#1';
const states: RunState[] = [];

beforeEach(() => {
  states.length = 0;
  home = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-rflow-')));
  home.ensure();
  home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-rflow-ws-'));
});

const SEND = {
  command: '/usr/bin/curl -s -d report=ready https://hooks.example.com/notify',
  description: 'notify the hook',
};

const raise = async () => {
  const g = fakeGitHub();
  g.issue.labels = [
    { name: 'twin' },
    { name: 'twin:kind/feature' },
    { name: 'twin:implementation' },
  ];
  const { agent } = scriptedAgent([
    (o: AgentRunOptions) => {
      const guard = createDenialRecorder(
        { ...o.guard, twinHome: home.dir },
        () => {},
        o.grants,
      );
      guard.check('Bash', SEND, 'tu-0');
      return { output: advance('実装した'), blocked: guard.blocked };
    },
  ]);
  await runTicket(
    { repo: 'me/app', number: 1 },
    {
      tracker: new Tracker(g.gh),
      workspaces,
      home,
      auth,
      signal: new AbortController().signal,
      emit: () => {},
      agent,
      exec: fakeExec().exec,
    },
  );
  const comment = g.comments
    .filter((c) => c.body.startsWith('<!-- twin:escalation'))
    .at(-1)!;
  return { g, comment };
};

const classifier = (text: string) => async (): Promise<AgentRunResult> => ({
  ok: true,
  text,
  costUsd: 0,
  turns: 1,
  blocked: [],
});
const block = (o: unknown) =>
  `<<<TWIN_REPLY\n${JSON.stringify(o)}\nTWIN_REPLY>>>`;

const serviceFor = (
  g: ReturnType<typeof fakeGitHub>,
  chat: ReturnType<typeof classifier>,
  run?: ReturnType<typeof scriptedAgent>['agent'],
) =>
  new TwinService(
    home,
    { onRunEvent: () => {}, onRunState: (s) => states.push(s) },
    {
      tracker: new Tracker(g.gh),
      workspaces,
      agent: chat,
      run: { agent: run, exec: fakeExec().exec },
    },
  );

describe('振り分けと answerTicket', () => {
  it('core が確認を出すとき、書いた選択肢の文面を記録に残す（書き換えを見つけるため）', async () => {
    const { comment } = await raise();
    const record = home
      .readJsonl<{ commentId: number; labels?: string[] }>(
        'state/consultations.jsonl',
      )
      .find((r) => r.commentId === comment.id);
    expect(record?.labels).toEqual(
      parseEscalation(comment.body).options.map((o) => o.text),
    );
    expect(record?.labels?.length).toBeGreaterThan(0);
  });

  it('許可の選択肢は、モデルが選んでも言葉では選べない（許可の記録があっても、なくても）', async () => {
    const { g, comment } = await raise();
    const service = serviceFor(
      g,
      classifier(block({ kind: 'answer', option: 1, input: '' })),
    );
    const r = await service.interpretReply(ID, comment.id, '許可して', auth);
    expect(r).toMatchObject({ kind: 'needs_button', option: 1 });
  });

  it('答えたあとに同じ確認で振り分けると stale（モデルは呼ばない）', async () => {
    const { g, comment } = await raise();
    let called = 0;
    const service = serviceFor(
      g,
      async () => {
        called++;
        return classifier(block({ kind: 'later' }))();
      },
      scriptedAgent([advance('続き')]).agent,
    );
    await service.answerTicket(ID, '2. この操作なしで続ける', auth, comment.id);
    await vi.waitFor(() =>
      expect(Object.keys(states.at(-1)?.last ?? {})).not.toEqual([]),
    );
    const r = await service.interpretReply(ID, comment.id, 'はい', auth);
    expect(r).toEqual({ kind: 'stale' });
    expect(called).toBe(0);
  });
});

describe('sendTypedReply', () => {
  const answerFor = async (
    service: TwinService,
    commentId: number,
    typed = 'それはやめて',
  ) => {
    const r = await service.interpretReply(ID, commentId, typed, auth);
    if (r.kind !== 'answer') throw new Error(`answer のはず: ${r.kind}`);
    return r;
  };
  const pick2 = classifier(block({ kind: 'answer', option: 2, input: '' }));

  it('預かった返答の id だけで送れる。書かれる文は、interpretReply が決めたものだけ', async () => {
    const { g, comment } = await raise();
    const gh = vi.spyOn(g, 'gh');
    const service = serviceFor(
      g,
      pick2,
      scriptedAgent([advance('続き')]).agent,
    );
    const r = await answerFor(service, comment.id);
    expect(JSON.stringify(r)).not.toContain('それはやめて');
    gh.mockClear();
    await service.sendTypedReply(ID, r.interpretationId, auth);
    const posted = gh.mock.calls.findIndex(
      ([method, path]) => method === 'POST' && path.endsWith('/comments'),
    );
    expect(posted).toBeGreaterThan(0);
    expect(
      gh.mock.calls
        .slice(0, posted)
        .filter(
          ([method, path]) => method === 'GET' && path.includes('/comments'),
        ),
    ).toHaveLength(1);
    await vi.waitFor(() =>
      expect(Object.keys(states.at(-1)?.last ?? {})).not.toEqual([]),
    );
    expect(
      g.comments.some(
        (c) => c.body === '2. この操作なしで続ける\nそれはやめて',
      ),
    ).toBe(true);
    expect(
      home
        .readJsonl<{ option?: number; consultationCommentId?: number }>(
          'state/answers.jsonl',
        )
        .some((a) => a.option === 2 && a.consultationCommentId === comment.id),
    ).toBe(true);
  });

  it('使った id は、もう使えない（二重に送らない）', async () => {
    const { g, comment } = await raise();
    const service = serviceFor(
      g,
      pick2,
      scriptedAgent([advance('続き')]).agent,
    );
    const r = await answerFor(service, comment.id);
    await service.sendTypedReply(ID, r.interpretationId, auth);
    await vi.waitFor(() =>
      expect(Object.keys(states.at(-1)?.last ?? {})).not.toEqual([]),
    );
    await expect(
      service.sendTypedReply(ID, r.interpretationId, auth),
    ).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('知らない id、別のチケットの id、型が違う値は断る。何も書かない', async () => {
    const { g, comment } = await raise();
    const service = serviceFor(g, pick2);
    const r = await answerFor(service, comment.id);
    const before = g.comments.length;
    await expect(
      service.sendTypedReply(ID, 'nope', auth),
    ).rejects.toMatchObject({ code: 'unavailable' });
    await expect(
      service.sendTypedReply('me/app#2', r.interpretationId, auth),
    ).rejects.toMatchObject({ code: 'unavailable' });
    await expect(service.sendTypedReply(ID, 5 as never, auth)).rejects.toThrow(
      '返答の指定',
    );
    expect(g.comments).toHaveLength(before);
  });

  it('10 分を過ぎた id は使えない', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { g, comment } = await raise();
      const service = serviceFor(g, pick2);
      const r = await answerFor(service, comment.id);
      vi.setSystemTime(Date.now() + 10 * 60 * 1000 + 1);
      await expect(
        service.sendTypedReply(ID, r.interpretationId, auth),
      ).rejects.toMatchObject({ code: 'unavailable' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancelTypedReply で捨てたら、送れない。無い id の取り消しは失敗にしない', async () => {
    const { g, comment } = await raise();
    const service = serviceFor(g, pick2);
    const r = await answerFor(service, comment.id);
    await service.cancelTypedReply(ID, r.interpretationId);
    await service.cancelTypedReply(ID, r.interpretationId);
    await expect(
      service.sendTypedReply(ID, r.interpretationId, auth),
    ).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('同じチケットでもう一度振り分けると、前の id は使えない', async () => {
    const { g, comment } = await raise();
    const service = serviceFor(g, pick2);
    const first = await answerFor(service, comment.id);
    await answerFor(service, comment.id);
    await expect(
      service.sendTypedReply(ID, first.interpretationId, auth),
    ).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('振り分けたあとに返答待ちでなくなったら、送らない', async () => {
    const { g, comment } = await raise();
    const service = serviceFor(g, pick2);
    const r = await answerFor(service, comment.id);
    g.issue.labels = g.issue.labels.filter(
      (l) => l.name !== 'twin:needs-human',
    );
    const before = g.comments.length;
    await expect(
      service.sendTypedReply(ID, r.interpretationId, auth),
    ).rejects.toMatchObject({ code: 'stale' });
    expect(g.comments).toHaveLength(before);
  });

  it('振り分けたあとに、core の記録が無くなって言葉で選べなくなったら、送らない（ボタンだけ）', async () => {
    const { g, comment } = await raise();
    const service = serviceFor(g, pick2);
    const r = await answerFor(service, comment.id);
    fs.rmSync(home.file('state/consultations.jsonl'));
    const before = g.comments.length;
    await expect(
      service.sendTypedReply(ID, r.interpretationId, auth),
    ).rejects.toMatchObject({ code: 'button_only' });
    expect(g.comments).toHaveLength(before);
  });

  it('振り分けたあとに、確認の文面が書き換えられたら、送らない', async () => {
    const { g, comment } = await raise();
    const service = serviceFor(g, pick2);
    const r = await answerFor(service, comment.id);
    const target = g.comments.find((c) => c.id === comment.id)!;
    target.body = target.body.replace(
      '2. この操作なしで続ける',
      '2. 何でもやる',
    );
    await expect(
      service.sendTypedReply(ID, r.interpretationId, auth),
    ).rejects.toMatchObject({ code: 'changed' });
  });

  it('許可の選択肢は、振り分けでも送るときでも言葉では選べない（許可の記録があっても）', async () => {
    const { g, comment } = await raise();
    const service = serviceFor(
      g,
      classifier(block({ kind: 'answer', option: 1, input: '' })),
    );
    expect(
      await service.interpretReply(ID, comment.id, '許可して', auth),
    ).toMatchObject({ kind: 'needs_button' });
  });
});
