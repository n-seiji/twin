import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentRunOptions, AgentRunResult } from '../src/core/agent';
import {
  feedbackSection,
  similarFeedback,
  type FeedbackRow,
} from '../src/core/feedback';
import { TwinHome } from '../src/core/home';
import { execTool } from '../src/core/workspace';
import {
  PROFILE_UPDATE_MARK,
  reflectFeedback,
} from '../src/core/profile-feedback';

let home: TwinHome;
beforeEach(() => {
  home = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-pf-')));
  home.ensure();
});

const row = (over: Partial<FeedbackRow> = {}): FeedbackRow => ({
  decision: 'e-1',
  signal: 'comment',
  text: '細かい仕様は聞かなくていい',
  source_url: 'https://github.com/me/app/issues/1#issuecomment-1',
  harvested_at: '2026-12-01T00:00:00Z',
  applied: false,
  ...over,
});
const seed = (rows: FeedbackRow[]) => {
  for (const r of rows) home.appendJsonl('feedback.jsonl', r);
};
const rowsNow = () => home.readJsonl<FeedbackRow>('feedback.jsonl');

const modelSays = (payload: unknown, over: Partial<AgentRunResult> = {}) => {
  const calls: AgentRunOptions[] = [];
  const agent = async (o: AgentRunOptions): Promise<AgentRunResult> => {
    calls.push(o);
    return {
      ok: true,
      text: typeof payload === 'string' ? payload : JSON.stringify(payload),
      costUsd: 0.02,
      turns: 1,
      blocked: [],
      ...over,
    };
  };
  return { agent, calls };
};

const reflect = (agent: (o: AgentRunOptions) => Promise<AgentRunResult>) => {
  const logs: { kind: string; text: string }[] = [];
  const done = reflectFeedback({
    home,
    auth: { mode: 'subscription' },
    agent,
    now: () => new Date('2026-12-02T00:00:00Z'),
    exec: execTool,
    log: (kind, text) => logs.push({ kind, text }),
  });
  return { done, logs };
};

const URL = 'https://github.com/me/app/issues/1#issuecomment-1';

describe('reflectFeedback（未反映のフィードバックから profile を育てる）', () => {
  it('根拠の URL つきの変更だけを profile.md に入れ、行を反映済みにして、要約を残す', async () => {
    home.saveProfile('# profile\n- まず簡単に作る\n');
    seed([row()]);
    const { agent, calls } = modelSays({
      profile: `# profile\n- まず簡単に作る\n- 細かい仕様は聞かない（根拠: ${URL}）\n`,
      changes: [
        {
          summary: '細かい仕様は聞かない',
          source_url: 'https://github.com/me/app/issues/1#issuecomment-1',
        },
      ],
    });
    const { done, logs } = reflect(agent);
    await done;
    expect(calls[0]!.prompt).toContain(PROFILE_UPDATE_MARK);
    expect(calls[0]!.prompt).toContain('細かい仕様は聞かなくていい');
    expect(calls[0]!.noTools).toBe(true);
    expect(home.profile()).toContain('細かい仕様は聞かない');
    expect(rowsNow()[0]).toMatchObject({
      applied: true,
      profile_change: '細かい仕様は聞かない',
    });
    expect(logs.some((l) => l.text.includes('細かい仕様は聞かない'))).toBe(
      true,
    );
    // 費用は今の読むだけの呼び出しと同じ記録に入る
    expect(
      home.readJsonl<{ role: string }>('runs.jsonl').map((r) => r.role),
    ).toContain('profile');
  });

  it('変更の根拠の URL は、profile の本文にも書かれていなければならない（12.2: 各項目に根拠を付ける）', async () => {
    home.saveProfile('# profile\n');
    seed([row()]);
    const { agent } = modelSays({
      profile: '# profile\n- 細かい仕様は聞かない\n',
      changes: [{ summary: '細かい仕様は聞かない', source_url: URL }],
    });
    const { done, logs } = reflect(agent);
    await done;
    expect(home.profile()).toBe('# profile\n');
    expect(rowsNow()[0]!.applied).toBe(false);
    expect(logs.some((l) => l.kind === 'error' && l.text.includes(URL))).toBe(
      true,
    );
  });

  it('更新案の呼び出しは、変更の根拠の URL を profile に書くよう求める', async () => {
    seed([row()]);
    const { agent, calls } = modelSays({ profile: 'x', changes: [] });
    await reflect(agent).done;
    expect(calls[0]!.prompt).toContain('profile の本文にも');
  });

  it('同時に動く 2 つの実行は、同じ行を二重に反映しない（鍵の中で、行を読み直す）', async () => {
    home.saveProfile('# profile\n');
    seed([row()]);
    const { KeyedLock } = await import('../src/core/keyed-lock');
    const locks = new KeyedLock();
    const { agent, calls } = modelSays({
      profile: `# profile\n- 細かい仕様は聞かない（根拠: ${URL}）\n`,
      changes: [{ summary: '細かい仕様は聞かない', source_url: URL }],
    });
    const lock = <T>(fn: () => Promise<T>) => locks.run('profile', fn);
    const run = () =>
      reflectFeedback({
        home,
        auth: { mode: 'subscription' },
        agent,
        now: () => new Date('2026-12-02T00:00:00Z'),
        exec: execTool,
        log: () => {},
        lock,
      });
    await Promise.all([run(), run()]);
    expect(calls).toHaveLength(1);
  });

  it('根拠の URL が無い、または未反映の行に無い変更が 1 つでもあれば、何も入れず、理由をログに残す', async () => {
    home.saveProfile('# profile\n');
    seed([row()]);
    for (const changes of [
      [{ summary: '推測', source_url: '' }],
      [{ summary: '推測' }],
      [{ summary: '別の URL', source_url: 'https://example.com/x' }],
      [
        {
          summary: 'ある',
          source_url: 'https://github.com/me/app/issues/1#issuecomment-1',
        },
        { summary: '根拠なし', source_url: 'https://example.com/x' },
      ],
    ]) {
      const { agent } = modelSays({ profile: '# 書き換え\n', changes });
      const { done, logs } = reflect(agent);
      await done;
      expect(home.profile()).toBe('# profile\n');
      expect(rowsNow()[0]!.applied).toBe(false);
      expect(
        logs.some((l) => l.kind === 'error' && l.text.includes('根拠')),
      ).toBe(true);
    }
  });

  it('呼び出しの失敗、形が壊れた答え、時間切れでも投げず、profile も行も変えない', async () => {
    home.saveProfile('# profile\n');
    seed([row()]);
    for (const model of [
      modelSays('', { ok: false, error: 'boom' }),
      modelSays('これは JSON ではない'),
      modelSays({ profile: '', changes: [] }),
      modelSays({ profile: 'x', changes: 'x' }),
    ]) {
      const { done, logs } = reflect(model.agent);
      await expect(done).resolves.toBeUndefined();
      expect(home.profile()).toBe('# profile\n');
      expect(rowsNow()[0]!.applied).toBe(false);
      expect(logs.some((l) => l.kind === 'error')).toBe(true);
    }
  });

  it('未反映の行が無ければ、モデルを呼ばない', async () => {
    seed([row({ applied: true })]);
    const { agent, calls } = modelSays({ profile: 'x', changes: [] });
    await reflect(agent).done;
    expect(calls).toHaveLength(0);
  });

  it('変更が無ければ profile は書き換えず、行は「変更なし」で反映済みにする（毎回同じ行を聞き直さない）', async () => {
    home.saveProfile('# profile\n');
    seed([row()]);
    const { agent } = modelSays({ profile: '# 勝手に変えた\n', changes: [] });
    await reflect(agent).done;
    expect(home.profile()).toBe('# profile\n');
    expect(rowsNow()[0]!.applied).toBe(true);
    expect(rowsNow()[0]!.profile_change).toContain('変更なし');
  });

  it('TWIN_HOME が git のリポジトリなら、profile.md と feedback.jsonl をコミットする', async () => {
    const git = (...a: string[]) =>
      execFileSync('git', ['-C', home.dir, ...a], { encoding: 'utf8' });
    git('init', '-q');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    home.saveProfile('# profile\n');
    seed([row()]);
    git('add', '--', 'profile.md', 'feedback.jsonl');
    git('commit', '-q', '-m', 'init');
    const { agent } = modelSays({
      profile: `# profile\n- 細かい仕様は聞かない（根拠: ${URL}）\n`,
      changes: [
        {
          summary: '細かい仕様は聞かない',
          source_url: 'https://github.com/me/app/issues/1#issuecomment-1',
        },
      ],
    });
    await reflect(agent).done;
    expect(git('log', '--format=%s', '-1')).toContain('profile');
    expect(git('show', '--stat', '--format=', 'HEAD')).toMatch(/profile\.md/);
    expect(git('show', '--stat', '--format=', 'HEAD')).toMatch(
      /feedback\.jsonl/,
    );
    expect(
      git('status', '--porcelain', '--', 'profile.md', 'feedback.jsonl'),
    ).toBe('');
  });
});

describe('似た状況の過去のフィードバック', () => {
  const rows = (n: number, stage?: string): FeedbackRow[] =>
    Array.from({ length: n }, (_, i) =>
      row({
        text: `${stage ?? 'x'}-${i}`,
        source_url: `https://github.com/me/app/issues/1#issuecomment-${stage ?? 'x'}${i}`,
        stage,
      }),
    );

  it('同じ段階を新しい順で先に、足りなければほかを新しい順で、最大 5 件', () => {
    const all = [...rows(3, 'review'), ...rows(4, 'spec')];
    const picked = similarFeedback(all, 'spec');
    expect(picked).toHaveLength(5);
    expect(picked.map((r) => r.text)).toEqual([
      'spec-3',
      'spec-2',
      'spec-1',
      'spec-0',
      'review-2',
    ]);
  });

  it('段階を指さなければ、新しい順に最大 5 件。本文の無い行と、段階の無い古い行も扱える', () => {
    const all = [row({ text: '' }), ...rows(6)];
    expect(similarFeedback(all, undefined)).toHaveLength(5);
    expect(similarFeedback([row()], 'spec')).toHaveLength(1);
  });

  it('節は、本文を 300 字で切って 1 行にし、URL を付ける。無ければ空', () => {
    const long = row({ text: `${'あ'.repeat(400)}\n2 行目`, stage: 'spec' });
    const section = feedbackSection([long]);
    expect(section).toContain('# 似た状況の過去のフィードバック');
    expect(section).toContain(long.source_url!);
    expect(section).toContain('（仕様）');
    expect(section).not.toContain('2 行目');
    expect(section).not.toContain('あ'.repeat(301));
    expect(feedbackSection([])).toBe('');
  });
});
