import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createReplyFlow } from '../src/renderer/reply-flow';
import { TwinHome } from '../src/core/home';
import { TwinService } from '../src/core/service';
import { Tracker, retryTransient } from '../src/core/tracker';
import type { RunState } from '../src/shared/types';
import { fakeExec, fakeGitHub, fakeWorkspaces } from './helpers';

/** 実行そのものは動かさず、始まったチケットと、終わらせる手だけを預かる */
const control = vi.hoisted(() => ({
  started: [] as string[],
  finish: new Map<string, () => void>(),
}));
vi.mock('../src/core/orchestrator', async (original) => ({
  ...(await original<typeof import('../src/core/orchestrator')>()),
  runTicket: (ref: { repo: string; number: number }) =>
    new Promise<string>((resolve) => {
      const id = `${ref.repo}#${ref.number}`;
      control.started.push(id);
      control.finish.set(id, () => resolve('done'));
    }),
}));

const escalation = `<!-- twin:escalation id=e-me-app-1-1 reason=agent -->\n### 判断をお願いします\n\n**draft PR を作れない**\n\n#### 質問\nどうする？\n\n#### 選択肢\n1. 本人が GitHub の画面で PR を作る（推奨）\n2. 方針を書く\n\n<sub>🤖 このコメントは分身（twin）が書きました</sub>`;
const auth = { mode: 'subscription' as const };
let states: RunState[];

/** POST pulls を、テストが放すまで待たせる */
function setup(retryAs?: 'owner' | 'agent' | 'reply') {
  const g = fakeGitHub();
  g.issue.labels = [
    'twin',
    'twin:kind/feature',
    'twin:implementation',
    'twin:needs-human',
  ].map((name) => ({ name }));
  g.state.branchAhead = 1;
  g.comments.push({
    id: 1,
    body: escalation,
    html_url: 'u#1',
    created_at: '2026-11-30T00:00:01Z',
    user: { login: 'me' },
  });
  let creating!: () => void;
  const inCreate = new Promise<void>((r) => (creating = r));
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const home = new TwinHome(
    fs.mkdtempSync(path.join(os.tmpdir(), 'twin-rpc-')),
  );
  home.ensure();
  home.saveConfig({
    ...home.loadConfig(),
    repos: ['me/app'],
    ...(retryAs === 'agent' ? { agentApp: { appId: '1' } } : {}),
  });
  home.appendJsonl('state/consultations.jsonl', {
    ticket: 'me/app#1',
    commentId: 1,
    reason: 'agent',
  });
  const gh: typeof g.gh = async (method, p, body) => {
    if (method === 'GET' && p.startsWith('repos/me/app/issues?'))
      return p.endsWith('state=open') ? [g.issue] : [];
    if (method === 'POST' && p === 'repos/me/app/pulls') {
      creating();
      await gate;
    }
    return g.gh(method, p, body);
  };
  let attempts = 0;
  const retrying = retryTransient(
    async (m, p, b) => {
      if (
        m === 'POST' &&
        p.endsWith(retryAs === 'reply' ? '/comments' : '/pulls') &&
        ++attempts === 1
      ) {
        creating();
        throw new Error('dial tcp: connection refused');
      }
      return g.gh(m, p, b);
    },
    [50],
  );
  const service = new TwinService(
    home,
    { onRunEvent: () => {}, onRunState: (s) => states.push(s) },
    {
      agent: async () => ({
        ok: true,
        text: '[]',
        costUsd: 0,
        turns: 1,
        blocked: [],
      }),
      tracker: new Tracker(retryAs && retryAs !== 'agent' ? retrying : gh),
      workspaces: fakeWorkspaces(() =>
        fs.mkdtempSync(path.join(os.tmpdir(), 'ws-')),
      ),
      run: {
        mintAgentToken: async () => ({
          token: 'fake',
          expiresAt: '2030-01-01T00:00:00Z',
        }),
        ghFor: () => retrying,
        exec: fakeExec().exec,
        sleep: async () => {},
      },
    },
  );
  return { g, service, inCreate, open, attempts: () => attempts };
}

beforeEach(() => {
  control.started.length = 0;
  control.finish.clear();
  states = [];
});

describe('openPullRequestAndContinue と同時実行', () => {
  it('ほかのチケットが動いていても、PR を作る間はこのチケットの枠を持ち続け、作れたら続ける', async () => {
    const { g, service, inCreate, open } = setup();
    await service.runTicket('me/app#2', auth);
    await service.runTicket('me/app#3', auth);
    const opening = service.openPullRequestAndContinue('me/app#1', auth);
    await inCreate;
    await expect(service.runTicket('me/app#1', auth)).rejects.toThrow('実行中');
    await expect(service.answerTicket('me/app#1', 'x', auth)).rejects.toThrow(
      '実行中',
    );
    expect(g.comments).toHaveLength(1);
    open();
    const state = await opening;
    expect(state.active.map((a) => a.ticket)).toContain('me/app#1');
    expect(control.started).toContain('me/app#1');
    expect(g.comments.at(-1)!.body).toContain('PR #101 を作成しました');
  });

  it('PR を作る間に止められたら、PR を知らせる返答を書かず、実行も始めず、枠を返す', async () => {
    const { g, service, inCreate, open } = setup();
    const opening = service.openPullRequestAndContinue('me/app#1', auth);
    await inCreate;
    await service.stopRun('me/app#1');
    // 止めても、PR の作成が終わるまで枠は残る
    await expect(service.runTicket('me/app#1', auth)).rejects.toThrow('実行中');
    open();
    await opening;
    expect(g.comments).toHaveLength(1);
    await service.listTickets(auth);
    expect(control.started).toEqual([]);
    expect(states.at(-1)).toMatchObject({
      active: [],
      last: { 'me/app#1': 'canceled' },
    });
    await service.runTicket('me/app#1', auth);
    expect(control.started).toEqual(['me/app#1']);
  });
});

it.each(['owner', 'agent'] as const)(
  '手動の PR 作成（%s）の再送を画面から中止できる',
  async (identity) => {
    const { g, service, inCreate, open, attempts } = setup(identity);
    open();
    const id = 'me/app#1';
    const opening = service.openPullRequestAndContinue(id, {
      ...auth,
      agentAppKey: 'fake',
    });
    await inCreate;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect((await service.runState()).active).toContainEqual({
      ticket: id,
      phase: 'running',
    });
    await service.stopRun(id);
    expect(await opening).toMatchObject({
      active: [],
      last: { [id]: 'canceled' },
    });
    expect(attempts()).toBe(1);
    expect(g.created).toHaveLength(0);
    expect(g.comments).toHaveLength(1);
    expect(control.started).toEqual([]);
  },
);

it('返答コメントの再送待ちで止めたら、投稿せず中止で枠を返す', async () => {
  const { g, service, inCreate, attempts } = setup('reply');
  const id = 'me/app#1';
  const posting = service.answerTicket(id, '方針です', auth, 1);
  await inCreate;
  await new Promise<void>((resolve) => setImmediate(resolve));
  await service.stopRun(id);
  // 投稿していないことを伝える。正常に返すと、画面は答え終えたものとして本人の文を捨てる
  await expect(posting).rejects.toThrow('返答は投稿していません');
  expect(await service.runState()).toMatchObject({
    active: [],
    last: { [id]: 'canceled' },
  });
  expect(attempts()).toBe(1);
  expect(g.comments).toHaveLength(1);
  expect(control.started).toEqual([]);
});

it('確認を読んでいる間に止めた返答も、投稿していないことを伝える', async () => {
  const { g, service } = setup();
  const id = 'me/app#1';
  const posting = service.answerTicket(id, '方針です', auth, 1);
  await service.stopRun(id);
  await expect(posting).rejects.toThrow('返答は投稿していません');
  expect(g.comments).toHaveLength(1);
  expect((await service.runState()).active).toEqual([]);
});

it('打った返答の再送待ちで止めたら、文を入力に戻し、相談を答え済みにしない', async () => {
  const { service, inCreate } = setup('reply');
  const id = 'me/app#1';
  const key = `${id}@1`;
  const text = '大事な方針';
  const answered = vi.fn();
  const reload = vi.fn();
  const flow = createReplyFlow(
    {
      interpretReply: async () => ({
        kind: 'direction',
        interpretationId: 'x',
        understood: '方針として受け取りました',
      }),
      sendTypedReply: async () => {
        await service.answerTicket(id, text, auth, 1);
      },
      cancelTypedReply: async () => {},
      askTwin: async () => {
        throw new Error('使わない');
      },
    } as unknown as Parameters<typeof createReplyFlow>[0],
    { isShown: () => true, later() {}, reload, answered },
  );
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    await flow.submit(
      text,
      {
        key,
        ticketId: id,
        consultationId: 1,
        bundle: false,
        title: '題',
        mark: 'judgement',
      } as unknown as Parameters<typeof flow.submit>[1],
      { place: 'home' },
    );
    await vi.advanceTimersByTimeAsync(5000);
  } finally {
    vi.useRealTimers();
  }
  await inCreate;
  await new Promise<void>((resolve) => setImmediate(resolve));
  await service.stopRun(id);
  await vi.waitFor(() => expect(flow.state().phase.kind).toBe('idle'));
  expect(flow.draft(key)).toBe(text);
  expect(answered).not.toHaveBeenCalled();
  expect(reload).toHaveBeenCalledOnce();
});
