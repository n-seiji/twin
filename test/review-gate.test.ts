import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { TwinHome } from '../src/core/home';
import { runTicket } from '../src/core/orchestrator';
import type { TriageOutput } from '../src/core/prompts';
import { Tracker, type GhApi } from '../src/core/tracker';
import type { RunEvent } from '../src/shared/types';
import {
  BASE_SHA,
  advance,
  appAnswer,
  approve,
  fakeExec,
  fakeGitHub,
  fakeWorkspaces,
  scriptedAgent,
} from './helpers';

let home: TwinHome;
let workspace: string;
const workspaces = fakeWorkspaces(() => workspace);

beforeEach(() => {
  home = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-gate-')));
  home.ensure();
  home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-gate-ws-'));
});

const run = (
  gh: GhApi,
  agent: ReturnType<typeof scriptedAgent>['agent'],
  opts: {
    exec?: ReturnType<typeof fakeExec>['exec'];
    events?: RunEvent[];
  } = {},
) =>
  runTicket(
    { repo: 'me/app', number: 1 },
    {
      tracker: new Tracker(gh),
      workspaces,
      home,
      auth: { mode: 'subscription' },
      signal: new AbortController().signal,
      emit: (e) => opts.events?.push(e),
      agent,
      exec: opts.exec ?? fakeExec().exec,
    },
  );

const labels = (g: ReturnType<typeof fakeGitHub>) =>
  g.issue.labels.map((l) => l.name);
const kinds = (g: ReturnType<typeof fakeGitHub>) =>
  g.comments.map((c) => /twin:(\w+)/.exec(c.body)?.[1]);
const impl = `<!-- twin:stage stage=implementation run=r1 outcome=advance -->\n### 実装\n\n実装した`;

describe('I1: レビューを飛ばせない', () => {
  it('実装のあとに種類が調査へ変わったら、レビュアーを黙って飛ばさず本人に聞く', async () => {
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/investigation' },
      { name: 'twin:review' },
    ];
    g.reply(impl);
    const { agent, calls } = scriptedAgent([advance('まとめ')]);
    expect(await run(g.gh, agent)).toBe('escalated');
    expect(calls).toHaveLength(0);
    expect(labels(g)).toContain('twin:needs-human');
    expect(labels(g)).toContain('twin:review');
    const esc = g.comments.at(-1)?.body ?? '';
    expect(esc).toContain(
      '実装済みの変更があるのに、この種類の手順にはレビューがありません',
    );
    expect(esc).toContain('種類を元に戻してレビューする（推奨）');
    expect(esc).toContain('変更を捨てて調査として報告する');
  });

  it('ステージが実装でも、実装のコメントが無く手順にレビューが無ければ、これまでどおり次へ進む', async () => {
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/investigation' },
      { name: 'twin:problem' },
    ];
    const { agent } = scriptedAgent([advance('調べた'), advance('報告')]);
    expect(await run(g.gh, agent)).toBe('done');
  });

  it('本人が答えたあとは、同じ確認を繰り返さず報告へ進む', async () => {
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/investigation' },
      { name: 'twin:review' },
    ];
    g.reply(impl);
    expect(await run(g.gh, scriptedAgent([]).agent)).toBe('escalated');
    appAnswer(home, g, 2, '2. 変更を捨てて調査として報告する');
    const { agent, calls } = scriptedAgent([advance('報告')]);
    expect(await run(g.gh, agent)).toBe('done');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.prompt).toContain('今のステージ: ⑥ 結果共有');
  });

  it('作業用コピーに書かれた WORKFLOW.md は読まず、ベースブランチのものを使う', async () => {
    fs.writeFileSync(
      path.join(workspace, 'WORKFLOW.md'),
      '---\nroutes:\n  feature: [problem, solutions, selection, report, done]\n---\n',
    );
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/feature' },
      { name: 'twin:implementation' },
    ];
    const { agent, calls } = scriptedAgent([
      advance('実装した'),
      advance('確認した'),
      approve,
      advance('まとめ'),
    ]);
    const ex = fakeExec();
    expect(await run(g.gh, agent, { exec: ex.exec })).toBe('done');
    expect(calls.map((c) => c.maxTurns)).toContain(30); // レビュアーが動いた
    // GitHub のベースブランチの先頭（ローカルの参照ではなく）から読む
    expect(g.contentRefs).toEqual([BASE_SHA]);
    expect(ex.calls.some((c) => c.startsWith('git show'))).toBe(false);
  });

  it('ベースブランチの WORKFLOW.md があれば、routes や hooks はそれに従う', async () => {
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/docs' },
      { name: 'twin:implementation' },
    ];
    const events: RunEvent[] = [];
    const { agent } = scriptedAgent([() => ({ ok: false, error: 'stop' })]);
    g.setWorkflow('---\nroutes:\n  docs: [implementation, report]\n---\n');
    await run(g.gh, agent, { events });
    expect(events.some((e) => e.text.includes('routes.docs'))).toBe(true);
  });
});

describe('I2: 調査は届けない', () => {
  const inv = () => {
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/investigation' },
      { name: 'twin:problem' },
    ];
    return g;
  };

  it('調査が実装を含む種類へ広がるなら、黙って広げず本人に聞く', async () => {
    const g = inv();
    const { agent, calls } = scriptedAgent([
      advance('変更が要る', { outcome: 'back', back_to: 'implementation' }),
    ]);
    expect(await run(g.gh, agent)).toBe('escalated');
    expect(calls).toHaveLength(1);
    expect(labels(g)).toContain('twin:kind/investigation');
    expect(labels(g)).not.toContain('twin:kind/feature');
    const esc = g.comments.at(-1)?.body ?? '';
    expect(esc).toContain('調査の結果、変更が必要だと判断しました');
    expect(esc).toContain('機能として進める（推奨）');
    expect(esc).toContain('報告だけで終える');
  });

  it('本人が答えたあとは、種類を機能に広げて進める', async () => {
    const g = inv();
    await run(
      g.gh,
      scriptedAgent([
        advance('変更が要る', { outcome: 'back', back_to: 'implementation' }),
      ]).agent,
    );
    // アプリで答えると、選んだ選択肢の番号が記録される。広げるのは、この記録があるときだけ
    const ask = g.comments.findLast((c) =>
      c.body.includes('reason=investigation_widen'),
    );
    g.reply('1. 機能として進める');
    home.appendJsonl('state/answers.jsonl', {
      ticket: 'me/app#1',
      commentId: g.comments.length,
      consultationCommentId: ask?.id,
      option: 1,
    });
    const { agent } = scriptedAgent([
      advance('やはり変更が要る', {
        outcome: 'back',
        back_to: 'implementation',
      }),
      () => ({ ok: false, error: 'stop' }),
    ]);
    await run(g.gh, agent);
    expect(labels(g)).toContain('twin:kind/feature');
    expect(labels(g)).toContain('twin:implementation');
  });

  it('調査の後に、ブランチにコミットがあれば error を記録する', async () => {
    const g = inv();
    const events: RunEvent[] = [];
    const ex = fakeExec({ ahead: 2 });
    await run(g.gh, scriptedAgent([advance('調べた'), advance('報告')]).agent, {
      exec: ex.exec,
      events,
    });
    expect(
      events.some((e) => e.kind === 'error' && e.text.includes('コミット')),
    ).toBe(true);
  });

  it('調査の後に、ブランチが push されていれば error を記録する', async () => {
    const g = inv();
    const events: RunEvent[] = [];
    const ex = fakeExec({ pushed: 'abc\trefs/heads/twin/app-1\n' });
    await run(g.gh, scriptedAgent([advance('調べた'), advance('報告')]).agent, {
      exec: ex.exec,
      events,
    });
    expect(
      events.some((e) => e.kind === 'error' && e.text.includes('push')),
    ).toBe(true);
  });

  it('何も届いていなければ error は出ない', async () => {
    const g = inv();
    const events: RunEvent[] = [];
    await run(g.gh, scriptedAgent([advance('調べた'), advance('報告')]).agent, {
      events,
    });
    expect(events.filter((e) => e.kind === 'error')).toEqual([]);
  });
});

describe('I4 / M6: 戻り先が無いときに同じステージを繰り返さない', () => {
  it('記載の修正が back_to なしで back と言ったら、バグに広げて ① へ戻る', async () => {
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/docs' },
      { name: 'twin:implementation' },
    ];
    const { agent, calls } = scriptedAgent([
      advance('文言の問題ではなかった', { outcome: 'back' }),
      () => ({ ok: false, error: 'stop' }),
    ]);
    await run(g.gh, agent);
    expect(labels(g)).toContain('twin:kind/bug');
    expect(labels(g)).toContain('twin:problem');
    expect(calls[1]?.prompt).toContain('今のステージ: ① 課題の深掘り');
  });

  it('広げても戻れないなら、14 回繰り返さず本人に聞く', async () => {
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/bug' },
      { name: 'twin:problem' },
    ];
    const { agent, calls } = scriptedAgent(
      Array.from({ length: 20 }, () =>
        advance('戻りたい', { outcome: 'back' }),
      ),
    );
    expect(await run(g.gh, agent)).toBe('escalated');
    expect(calls).toHaveLength(1);
    expect(labels(g)).toContain('twin:needs-human');
  });

  it('上書きした手順に、戻り先を含む種類が無ければ、先へ進めず本人に聞く', async () => {
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/docs' },
      { name: 'twin:implementation' },
    ];
    const { agent, calls } = scriptedAgent([
      advance('選び直したい', { outcome: 'back', back_to: 'selection' }),
    ]);
    const wf = `---\nroutes:\n  feature: [problem, solutions, implementation, review, report, done]\n  bug: [problem, implementation, review, report, done]\n---\n`;
    g.setWorkflow(wf);
    expect(await run(g.gh, agent)).toBe('escalated');
    expect(calls).toHaveLength(1);
    expect(labels(g)).toContain('twin:implementation');
    expect(labels(g)).not.toContain('twin:selection');
  });
});

describe('I5: 振り分けは二度しない', () => {
  const triage: TriageOutput = {
    kind: 'bug',
    reason: 'r',
    goal: 'g',
    smallest_change: 's',
  };

  it('振り分けのコメントがあり種類のラベルが無ければ、エージェントを動かさず印の種類を付け直す', async () => {
    const g = fakeGitHub();
    g.issue.labels = [{ name: 'twin' }];
    let failOnce = true;
    const gh: GhApi = async (m, p, b) => {
      if (m === 'PUT' && p.endsWith('/labels') && failOnce) {
        failOnce = false;
        throw new Error('gh api PUT: HTTP 502');
      }
      return g.gh(m, p, b);
    };
    await expect(run(gh, scriptedAgent([triage]).agent)).rejects.toThrow('502');
    const second = scriptedAgent([
      advance('原因', { goal: 'g', smallest_change: 's' }),
      () => ({ ok: false, error: 'stop' }),
    ]);
    await run(gh, second.agent);
    expect(
      second.calls.filter((c) => c.guard.readOnly && c.maxTurns === 8),
    ).toHaveLength(0);
    expect(kinds(g).filter((k) => k === 'triage')).toHaveLength(1);
    expect(labels(g)).toContain('twin:kind/bug');
    expect(second.calls[0]?.prompt).toContain('今のステージ: ① 課題の深掘り');
  });
});

describe('M1: ラベルの書き込みで他の変更を戻さない', () => {
  it('実行中に GitHub 側で種類が変わっても、ステージを書くときに元へ戻さない', async () => {
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/feature' },
      { name: 'twin:solutions' },
    ];
    const { agent } = scriptedAgent([
      () => {
        g.issue.labels = [
          { name: 'twin' },
          { name: 'twin:kind/docs' },
          { name: 'twin:solutions' },
        ];
        return { output: advance('案') };
      },
      () => ({ ok: false, error: 'stop' }),
    ]);
    await run(g.gh, agent);
    expect(labels(g)).toContain('twin:kind/docs');
    expect(labels(g)).not.toContain('twin:kind/feature');
  });
});

describe('M2: 秘密は記録に残さない', () => {
  it('エージェントの発言や道具の引数にあるトークンを、ログと画面向けの記録で伏せる。ログのファイルは本人だけが読める', async () => {
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/docs' },
      { name: 'twin:implementation' },
    ];
    const events: RunEvent[] = [];
    const { agent } = scriptedAgent([
      (o) => {
        o.onEvent({
          kind: 'tool',
          text: 'Bash curl -H "Authorization: Bearer ghp_abcdefghijklmnopqrstuvwxyz0123456789" x',
        });
        o.onEvent({
          kind: 'text',
          text: 'ANTHROPIC_API_KEY=sk-ant-api03-SECRETSECRET',
        });
        return { ok: false, error: 'stop' };
      },
    ]);
    await run(g.gh, agent, { events });
    const dir = home.file('logs');
    const files = fs.readdirSync(dir);
    const raw = files
      .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))
      .join('');
    expect(raw).not.toContain('ghp_abcdefghijkl');
    expect(raw).not.toContain('sk-ant-api03');
    expect(JSON.stringify(events)).not.toContain('ghp_abcdefghijkl');
    expect(JSON.stringify(events)).not.toContain('sk-ant-api03');
    for (const f of files)
      expect(fs.statSync(path.join(dir, f)).mode & 0o777).toBe(0o600);
  });
});
