import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hasStageLabel } from '../src/core/domain';
import { TwinHome } from '../src/core/home';
import { runTicket } from '../src/core/orchestrator';
import {
  isTriageOutput,
  triagePrompt,
  triageSchema,
} from '../src/core/prompts';
import { Tracker, type GhApi } from '../src/core/tracker';
import {
  TICKET_PRIORITY_FILE,
  recordOwnerPriority,
  storedPriorities,
} from '../src/core/ticket-priority';
import { DEFAULT_DEFINITIONS } from '../src/shared/definitions';
import type { Ticket } from '../src/shared/types';
import { fakeExec, fakeGitHub, fakeWorkspaces, scriptedAgent } from './helpers';

const ticket = { id: 'me/app#1', title: 't', url: 'u', body: 'b' } as Ticket;
const base = {
  kind: 'docs',
  reason: 'README だけ',
  goal: 'g',
  smallest_change: 's',
};

describe('振り分けの優先度の判断', () => {
  it('プロンプトに、本人の急ぎ・大事の基準（definitions.yaml）が入る', () => {
    const p = triagePrompt({
      ticket,
      comments: [],
      priority: { urgent: '今週のリリースに絡む', important: '売上に直結する' },
    });
    expect(p).toContain('今週のリリースに絡む');
    expect(p).toContain('売上に直結する');
    expect(triagePrompt({ ticket, comments: [] })).toContain(
      DEFAULT_DEFINITIONS.priority.urgent,
    );
  });

  it('答えの形に、急ぎ・大事・理由がある', () => {
    const s = triageSchema(DEFAULT_DEFINITIONS.kinds);
    expect(s.required).toEqual(
      expect.arrayContaining(['urgent', 'important', 'priority_reason']),
    );
  });

  it('優先度が欠けていても壊れていても、種類の振り分けとしては成り立つ', () => {
    expect(isTriageOutput(base)).toBe(true);
    expect(isTriageOutput({ ...base, urgent: 'はい' })).toBe(true);
  });
});

describe('振り分けが優先度を記録する', () => {
  let home: TwinHome;
  let workspace: string;
  const workspaces = fakeWorkspaces(() => workspace);
  beforeEach(() => {
    home = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-pt-')));
    home.ensure();
    home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-pt-ws-'));
  });
  const run = (gh: GhApi, agent: ReturnType<typeof scriptedAgent>['agent']) =>
    runTicket(
      { repo: 'me/app', number: 1 },
      {
        tracker: new Tracker(gh),
        workspaces,
        home,
        auth: { mode: 'subscription' },
        signal: new AbortController().signal,
        emit: () => undefined,
        agent,
        exec: fakeExec().exec,
      },
    );
  const untriaged = () => {
    const g = fakeGitHub();
    g.issue.labels = [{ name: 'twin' }];
    return g;
  };
  // 振り分けのあと、実装役が何も返さず止まる（優先度の記録だけを見る）
  const stop = () => ({ ok: false as const, error: 'stop' });

  it('急ぎ・大事・理由を by: twin で記録する', async () => {
    const g = untriaged();
    await run(
      g.gh,
      scriptedAgent([
        {
          ...base,
          urgent: true,
          important: false,
          priority_reason: '  期限が明日\nです ',
        },
        stop,
      ]).agent,
    );
    expect(storedPriorities(home)['me/app#1']).toMatchObject({
      urgent: true,
      important: false,
      reason: '期限が明日 です',
      by: 'twin',
    });
  });

  it('GitHub のコメントには優先度を書かない（アプリの記録だけ）', async () => {
    const g = untriaged();
    await run(
      g.gh,
      scriptedAgent([
        {
          ...base,
          urgent: true,
          important: true,
          priority_reason: '秘密の理由',
        },
        stop,
      ]).agent,
    );
    expect(g.comments.map((c) => c.body).join('\n')).not.toContain(
      '秘密の理由',
    );
  });

  it('本人が付けた優先度は、振り分けで上書きしない', async () => {
    recordOwnerPriority(home, 'me/app#1', { urgent: false, important: false });
    const g = untriaged();
    await run(
      g.gh,
      scriptedAgent([
        { ...base, urgent: true, important: true, priority_reason: 'r' },
        stop,
      ]).agent,
    );
    expect(storedPriorities(home)['me/app#1']).toMatchObject({
      urgent: false,
      important: false,
      by: 'owner',
    });
  });

  it('優先度が壊れていても、種類は振り分けて、優先度は未設定のまま', async () => {
    const g = untriaged();
    await run(g.gh, scriptedAgent([{ ...base, urgent: 'yes' }, stop]).agent);
    expect(g.issue.labels.map((l) => l.name)).toContain('twin:kind/docs');
    expect(storedPriorities(home)['me/app#1']).toBeUndefined();
  });

  it('優先度を書けなくても、種類は振り分けて先へ進み、警告を残す', async () => {
    const g = untriaged();
    const append = home.appendJsonl.bind(home);
    vi.spyOn(home, 'appendJsonl').mockImplementation((file, row) => {
      if (file === TICKET_PRIORITY_FILE) throw new Error('disk full');
      return append(file, row);
    });
    const events: string[] = [];
    await runTicket(
      { repo: 'me/app', number: 1 },
      {
        tracker: new Tracker(g.gh),
        workspaces,
        home,
        auth: { mode: 'subscription' },
        signal: new AbortController().signal,
        emit: (e) => events.push(e.text),
        agent: scriptedAgent([
          { ...base, urgent: true, important: true, priority_reason: 'r' },
          stop,
        ]).agent,
        exec: fakeExec().exec,
      },
    );
    expect(g.issue.labels.map((l) => l.name)).toContain('twin:kind/docs');
    expect(hasStageLabel(g.issue.labels.map((l) => l.name))).toBe(true);
    expect(events.join('\n')).toContain('優先度を記録できませんでした');
  });
});
