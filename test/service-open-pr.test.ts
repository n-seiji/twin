import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TwinHome } from '../src/core/home';
import { TwinService } from '../src/core/service';
import { Tracker } from '../src/core/tracker';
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
function setup() {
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
  home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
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
      tracker: new Tracker(gh),
      workspaces: fakeWorkspaces(() =>
        fs.mkdtempSync(path.join(os.tmpdir(), 'ws-')),
      ),
      run: { exec: fakeExec().exec, sleep: async () => {} },
    },
  );
  return { g, service, inCreate, open };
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
