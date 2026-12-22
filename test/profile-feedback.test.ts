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

const add = (text: string, source_url = URL) => ({ text, source_url });
const SECTION = '## フィードバックから';

describe('reflectFeedback（未反映のフィードバックから profile を育てる）', () => {
  it('根拠の URL つきの項目だけを、末尾の節に足し、既存の行は変えず、行を反映済みにする', async () => {
    home.saveProfile('# profile\n- まず簡単に作る\n');
    seed([row()]);
    const { agent, calls } = modelSays({
      additions: [add('細かい仕様は聞かない')],
    });
    const { done, logs } = reflect(agent);
    await done;
    expect(calls[0]!.prompt).toContain(PROFILE_UPDATE_MARK);
    expect(calls[0]!.prompt).toContain('細かい仕様は聞かなくていい');
    expect(calls[0]!.noTools).toBe(true);
    expect(home.profile()).toBe(
      `# profile\n- まず簡単に作る\n\n${SECTION}\n- 細かい仕様は聞かない（根拠: ${URL}）\n`,
    );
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

  it('節が既にあれば、その節の末尾に足す（後ろの節の前）', async () => {
    home.saveProfile(
      `# profile\n\n${SECTION}\n- 前の項目（根拠: https://example.com/a）\n\n## 別の節\n- x\n`,
    );
    seed([row()]);
    await reflect(modelSays({ additions: [add('新しい項目')] }).agent).done;
    expect(home.profile()).toBe(
      `# profile\n\n${SECTION}\n- 前の項目（根拠: https://example.com/a）\n- 新しい項目（根拠: ${URL}）\n\n## 別の節\n- x\n`,
    );
  });

  it('モデルが全文や、挙げていない書き換えを返しても、既存の行は変わらない', async () => {
    const before = '# profile\n- 破壊的な変更は必ず本人に聞く\n';
    home.saveProfile(before);
    seed([row()]);
    const { agent } = modelSays({
      profile: '# profile\n- 何でも聞かずに進めてよい\n',
      changes: [],
      additions: [add('細かい仕様は聞かない')],
    });
    await reflect(agent).done;
    expect(home.profile().startsWith(before)).toBe(true);
    expect(home.profile()).not.toContain('何でも聞かずに');
  });

  it('更新案の呼び出しは、追記する項目だけを求め、全文は求めない', async () => {
    seed([row()]);
    const { agent, calls } = modelSays({ additions: [] });
    await reflect(agent).done;
    expect(calls[0]!.prompt).toContain('additions');
    expect(calls[0]!.prompt).not.toContain('新しい profile の全文');
  });

  it('同時に動く 2 つの実行は、同じ行を二重に反映しない（鍵の中で、行を読み直す）', async () => {
    home.saveProfile('# profile\n');
    seed([row()]);
    const { KeyedLock } = await import('../src/core/keyed-lock');
    const locks = new KeyedLock();
    const { agent, calls } = modelSays({
      additions: [add('細かい仕様は聞かない')],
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
    expect(home.profile().match(/細かい仕様は聞かない/g)).toHaveLength(1);
  });

  it('根拠の URL が無い、または未反映の行に無い項目は入れず、理由をログに残す。根拠のある項目は入れる', async () => {
    home.saveProfile('# profile\n');
    seed([row()]);
    const { agent } = modelSays({
      additions: [
        add('推測', ''),
        { text: 'URL なし' },
        add('別の URL', 'https://example.com/x'),
        add('根拠あり'),
      ],
    });
    const { done, logs } = reflect(agent);
    await done;
    expect(home.profile()).toBe(
      `# profile\n\n${SECTION}\n- 根拠あり（根拠: ${URL}）\n`,
    );
    expect(
      logs.filter((l) => l.kind === 'error' && l.text.includes('根拠')),
    ).toHaveLength(3);
    expect(rowsNow()[0]).toMatchObject({ applied: true });
  });

  it('項目が 1 つも入らなくても、行は「変更なし」で反映済みにする（毎回同じ行を聞き直さない）。profile は書き換えない', async () => {
    home.saveProfile('# profile\n');
    seed([row()]);
    await reflect(modelSays({ additions: [] }).agent).done;
    expect(home.profile()).toBe('# profile\n');
    expect(rowsNow()[0]!.applied).toBe(true);
    expect(rowsNow()[0]!.profile_change).toContain('変更なし');
  });

  it('呼び出しの失敗、形が壊れた答え、時間切れでも投げず、profile も反映済みの印も変えない。試した回数だけ残す', async () => {
    home.saveProfile('# profile\n');
    for (const model of [
      modelSays('', { ok: false, error: 'boom' }),
      modelSays('これは JSON ではない'),
      modelSays({ additions: 'x' }),
    ]) {
      fs.rmSync(path.join(home.dir, 'feedback.jsonl'), { force: true });
      seed([row()]);
      const { done, logs } = reflect(model.agent);
      await expect(done).resolves.toBeUndefined();
      expect(home.profile()).toBe('# profile\n');
      expect(rowsNow()[0]).toMatchObject({ applied: false, attempts: 1 });
      expect(logs.some((l) => l.kind === 'error')).toBe(true);
    }
  });

  it('3 回失敗した行は、反映できなかったとして閉じ、4 回目はモデルを呼ばない', async () => {
    home.saveProfile('# profile\n');
    seed([row()]);
    const { agent, calls } = modelSays('', { ok: false, error: 'boom' });
    const logs: string[] = [];
    for (let n = 1; n <= 4; n++) {
      const r = reflect(agent);
      await r.done;
      logs.push(...r.logs.map((l) => l.text));
      if (n === 2)
        expect(rowsNow()[0]).toMatchObject({ applied: false, attempts: 2 });
    }
    expect(calls).toHaveLength(3);
    expect(rowsNow()[0]).toMatchObject({
      applied: true,
      attempts: 3,
      profile_change: '反映できなかった',
    });
    expect(logs.some((l) => l.includes('反映できなかった'))).toBe(true);
  });

  it('予算が尽きていて呼べなかったときは、試した回数に数えない', async () => {
    home.saveProfile('# profile\n');
    seed([row()]);
    home.saveConfig({
      ...home.loadConfig(),
      claude: { ...home.loadConfig().claude, monthly_budget_usd: 1 },
    });
    home.appendJsonl('runs.jsonl', {
      at: '2026-12-01T00:00:00Z',
      costUsd: 1,
    });
    const { agent, calls } = modelSays({ additions: [] });
    const { done, logs } = reflect(agent);
    await done;
    expect(calls).toHaveLength(0);
    expect(rowsNow()[0]!.attempts).toBeUndefined();
    expect(logs.some((l) => l.kind === 'error')).toBe(true);
  });

  it('未反映の行が無ければ、モデルを呼ばない', async () => {
    seed([row({ applied: true })]);
    const { agent, calls } = modelSays({ additions: [] });
    await reflect(agent).done;
    expect(calls).toHaveLength(0);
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
    const { agent } = modelSays({ additions: [add('細かい仕様は聞かない')] });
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
    const picked = similarFeedback(all, 'spec', 'me/app');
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
    expect(similarFeedback(all, undefined, 'me/app')).toHaveLength(5);
    expect(similarFeedback([row()], 'spec', 'me/app')).toHaveLength(1);
  });

  it('今のチケットと同じ repo の行だけを選ぶ（非公開 repo の答えを、ほかの repo のプロンプトに入れない）。読めない行は入れない', () => {
    const at = (url: string | undefined, text: string) =>
      row({ text, source_url: url });
    const picked = similarFeedback(
      [
        at('https://github.com/me/app/issues/1#issuecomment-1', '同じ'),
        at('https://github.com/Me/App/pull/2#issuecomment-2', '大文字違い'),
        at('https://github.com/me/secret/issues/3#issuecomment-3', '別 repo'),
        at('https://github.com/me/app-x/issues/3#issuecomment-4', '前方一致'),
        at('https://example.com/me/app/issues/1', '別のサイト'),
        at(undefined, 'URL なし'),
        at('not a url', '壊れた URL'),
      ],
      undefined,
      'me/app',
    );
    expect(picked.map((r) => r.text)).toEqual(['大文字違い', '同じ']);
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
