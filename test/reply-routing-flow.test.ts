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

  it('「この操作なしで続ける」を選ぶ文は、返ってきた返答のまま answerTicket が書き、選んだ番号を記録する', async () => {
    const { g, comment } = await raise();
    const service = serviceFor(
      g,
      classifier(block({ kind: 'answer', option: 2, input: '' })),
      scriptedAgent([advance('続き')]).agent,
    );
    const r = await service.interpretReply(
      ID,
      comment.id,
      'それはやめて',
      auth,
    );
    if (r.kind !== 'answer') throw new Error(`answer のはず: ${r.kind}`);
    expect(r.text).toBe('2. この操作なしで続ける\nそれはやめて');
    await service.answerTicket(ID, r.text, auth, r.consultationId);
    await vi.waitFor(() => expect(states.at(-1)?.lastStatus).toBeDefined());
    expect(g.comments.some((c) => c.body === r.text)).toBe(true);
    expect(
      home
        .readJsonl<{ option?: number; consultationCommentId?: number }>(
          'state/answers.jsonl',
        )
        .some((a) => a.option === 2 && a.consultationCommentId === comment.id),
    ).toBe(true);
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
    await vi.waitFor(() => expect(states.at(-1)?.lastStatus).toBeDefined());
    const r = await service.interpretReply(ID, comment.id, 'はい', auth);
    expect(r).toEqual({ kind: 'stale' });
    expect(called).toBe(0);
  });
});
