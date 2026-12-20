import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TwinHome } from '../src/core/home';
import { stagePrompt, stageSchema } from '../src/core/prompts';
import { TwinService } from '../src/core/service';
import {
  TICKET_SUMMARIES_FILE,
  latestTicketSummary,
  parseTicketSummary,
  saveTicketSummary,
} from '../src/core/ticket-summary';
import { buildChatContext } from '../src/core/chat-context';
import { parseEscalation } from '../src/shared/escalation';
import { replyPrompt } from '../src/core/reply-routing';
import { TICKET_SUMMARY_MAX_CHARS, type RunEvent } from '../src/shared/types';
import { ESCALATION_BODY } from './chat-fixtures';
import { Tracker } from '../src/core/tracker';
import {
  advance,
  fakeExec,
  fakeGitHub,
  fakeWorkspaces,
  scriptedAgent,
} from './helpers';
import { landingEnv } from './landing-env';

const env = landingEnv();
const SENTENCE =
  '再起動で止まるバグを直す件です。原因は、起動時に実行中の行を拾っていないことです。';

describe('parseTicketSummary（エージェントの文は外から来るデータ。壊れていても落とさない）', () => {
  it('文字列だけを使う。改行は空白にして 1 段落にし、前後を整える', () => {
    expect(parseTicketSummary(`  ${SENTENCE}\n\n次の段落です。 `)).toBe(
      `${SENTENCE} 次の段落です。`,
    );
    for (const bad of [undefined, null, 3, {}, ['a'], '', '  \n ']) {
      expect(parseTicketSummary(bad)).toBeUndefined();
    }
  });

  it('改行だけでなく、行・段落の区切り、全角・不間断の空白、CR も、空白 1 つにまとめる', () => {
    expect(parseTicketSummary('a\r\nb\u2028c\u2029d\u3000\u00A0 e\t\tf')).toBe(
      'a b c d e f',
    );
  });

  it('長すぎる文は上限で切る', () => {
    const r = parseTicketSummary('あ'.repeat(500))!;
    expect([...r]).toHaveLength(TICKET_SUMMARY_MAX_CHARS);
  });
});

describe('state/ticket-summaries.jsonl は、チケットごとに最新の 1 行だけ', () => {
  const home = () => {
    const h = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-sum-')));
    h.ensure();
    return h;
  };
  const rec = (ticket: string, text: string) => ({
    ticket,
    text,
    stage: 'review' as const,
    at: '2026-12-09T00:00:00Z',
  });

  it('同じチケットは上書きし、別のチケットは残す。最新を読む', () => {
    const h = home();
    saveTicketSummary(h, rec('me/app#1', 'a'));
    saveTicketSummary(h, rec('me/app#2', 'b'));
    saveTicketSummary(h, rec('me/app#1', 'c'));
    const rows = h.readJsonl<unknown>(TICKET_SUMMARIES_FILE);
    expect(rows).toHaveLength(2);
    expect(latestTicketSummary(rows, 'me/app#1')).toEqual({
      text: 'c',
      stage: 'review',
      at: '2026-12-09T00:00:00Z',
    });
    expect(latestTicketSummary(rows, 'me/app#9')).toBeUndefined();
  });

  it('形の違う行は読まずに捨てる（ファイルは壊れうる）。壊れたファイルの上にも書ける', () => {
    expect(
      latestTicketSummary(
        [
          null,
          'x',
          { ticket: 'me/app#1' },
          { ...rec('me/app#1', 'ok'), stage: 'nope' },
        ],
        'me/app#1',
      ),
    ).toBeUndefined();
    const h = home();
    fs.writeFileSync(h.file(TICKET_SUMMARIES_FILE), '{broken\n[1]\n');
    saveTicketSummary(h, rec('me/app#1', 'a'));
    expect(h.readJsonl(TICKET_SUMMARIES_FILE)).toHaveLength(1);
  });
});

describe('ステージの出力の ticket_summary', () => {
  it('どのステージでも、書くよう求め、スキーマは説明だけにする（required にしない・型や長さで縛らない）', () => {
    for (const stage of [
      'problem',
      'solutions',
      'implementation',
      'review',
      'report',
    ] as const) {
      const schema = stageSchema(stage);
      // 型で縛ると、文字列でない値で構造化出力の再試行が尽き、parseTicketSummary に届く前にステージが失敗する
      expect(schema.properties.ticket_summary).not.toHaveProperty('type');
      expect(schema.properties.ticket_summary.description).toBeTruthy();
      expect(schema.required).not.toContain('ticket_summary');
      expect(JSON.stringify(schema.properties.ticket_summary)).not.toContain(
        'maxLength',
      );
    }
  });

  it('ステージの指示で、話し言葉で全体を書き直すよう求め、今の状況は書かせない', () => {
    const p = stagePrompt({
      ticket: { id: 'me/app#1', title: 't', body: 'b', url: 'u' },
      stage: 'review',
      comments: [],
      workspace: '/w',
      branch: 'twin/app-1',
      baseBranch: 'main',
      autonomy: 'supervised',
      notes: [],
      permits: [],
    } as unknown as Parameters<typeof stagePrompt>[0]);
    expect(p).toContain('ticket_summary');
    expect(p).toContain('毎回書き直す');
    expect(p).toContain('今の状況');
  });

  it('最初のステージ（課題）のリードが書いた要約を、形を直して、state に保存する', async () => {
    env.setAutonomy('supervised');
    const g = env.gitHub();
    const { agent } = scriptedAgent([
      advance('要約を書いた', {
        ticket_summary: `秘密の要約です。\n${SENTENCE}`,
      }),
      ...Array.from({ length: 10 }, () => advance('x')),
    ]);
    await env.run(g.gh, agent, env.exec().exec);
    const rows = env.home.readJsonl<{
      ticket: string;
      text: string;
      stage: string;
    }>(TICKET_SUMMARIES_FILE);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      ticket: 'me/app#1',
      text: `秘密の要約です。 ${SENTENCE}`,
      stage: 'problem',
    });
  });

  it('壊れた要約でもステージは失敗せず、何も保存しない', async () => {
    env.setAutonomy('supervised');
    const g = env.gitHub();
    const { agent } = scriptedAgent([
      advance('x', { ticket_summary: { a: 1 } }),
      ...Array.from({ length: 10 }, () => advance('x')),
    ]);
    await env.run(g.gh, agent, env.exec().exec);
    // 要約が壊れていても、ステージの成果は Issue に書かれる
    expect(g.comments.some((c) => c.body.includes('twin:stage'))).toBe(true);
    expect(env.home.readJsonl(TICKET_SUMMARIES_FILE)).toHaveLength(0);
  });
});

describe('要約は、公開の GitHub コメントにも、読み取り専用の相談の文脈にも、返答の分類にも入れない', () => {
  const MARKER = '要約の目印ZZ9';

  it('要約つきでステージを動かしたあと、書いたコメントの本文と、相談の文脈と、分類のプロンプトに目印が無い', async () => {
    env.setAutonomy('supervised');
    const g = env.gitHub();
    const events: RunEvent[] = [];
    const { agent } = scriptedAgent([
      advance('成果です', { ticket_summary: `${MARKER}です。${SENTENCE}` }),
      ...Array.from({ length: 10 }, () => advance('x')),
    ]);
    await env.run(g.gh, agent, env.exec().exec, events);
    // 要約は保存されている（この後の「無い」が、そもそも書かれなかったからではないことの確認）
    expect(
      env.home.readJsonl<{ text: string }>(TICKET_SUMMARIES_FILE)[0].text,
    ).toContain(MARKER);

    expect(g.comments.length).toBeGreaterThan(0);
    expect(g.comments.some((c) => c.body.includes(MARKER))).toBe(false);

    const tracker = new Tracker(g.gh);
    const ref = { repo: 'me/app', number: 1 };
    const t = await tracker.getTicket(ref);
    const comments = await tracker.getComments(ref);
    const context = buildChatContext({
      now: new Date('2026-12-09T00:00:00Z'),
      viewer: 'me',
      tickets: [t],
      mentioned: [t],
      comments: new Map([[t.id, comments]]),
      runLogs: new Map([[t.id, events]]),
    });
    expect(context).toContain(t.title);
    expect(context).not.toContain(MARKER);

    const prompt = replyPrompt(parseEscalation(ESCALATION_BODY), 'はい');
    expect(prompt).not.toContain(MARKER);
  });
});

describe('getTicket の summary', () => {
  const service = () => {
    const g = fakeGitHub();
    const home = new TwinHome(
      fs.mkdtempSync(path.join(os.tmpdir(), 'twin-sumrpc-')),
    );
    home.ensure();
    home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
    const s = new TwinService(
      home,
      { onRunEvent: () => {}, onRunState: () => {} },
      {
        tracker: new Tracker(g.gh),
        workspaces: fakeWorkspaces(() =>
          fs.mkdtempSync(path.join(os.tmpdir(), 'ws-')),
        ),
        run: {
          agent: scriptedAgent([]).agent,
          exec: fakeExec().exec,
          sleep: async () => {},
        },
      },
    );
    return { s, home };
  };

  it('保存した要約（文、書いたステージ、時刻）を返す。無ければ付けない', async () => {
    const { s, home } = service();
    expect((await s.getTicket('me/app#1')).summary).toBeUndefined();
    saveTicketSummary(home, {
      ticket: 'me/app#1',
      text: SENTENCE,
      stage: 'implementation',
      at: '2026-12-09T00:00:00Z',
    });
    expect((await s.getTicket('me/app#1')).summary).toEqual({
      text: SENTENCE,
      stage: 'implementation',
      at: '2026-12-09T00:00:00Z',
    });
  });

  it('ファイルが読めなくても、チケットは返す', async () => {
    const { s, home } = service();
    fs.mkdirSync(home.file(TICKET_SUMMARIES_FILE), { recursive: true });
    const d = await s.getTicket('me/app#1');
    expect(d.ticket.id).toBe('me/app#1');
    expect(d.summary).toBeUndefined();
  });
});
