import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { TwinHome } from '../src/core/home';
import { TwinService } from '../src/core/service';
import { runTicket } from '../src/core/orchestrator';
import { stageComment, type StageOutput } from '../src/core/prompts';
import { Tracker, type GhApi } from '../src/core/tracker';
import {
  BRANCH,
  advance,
  appAnswer,
  approve,
  fakeExec,
  NO_SPEC_WORKFLOW,
  fakeGitHub,
  fakeWorkspaces,
  scriptedAgent,
  type Script,
} from './helpers';
import type { RunEvent } from '../src/shared/types';

let home: TwinHome;
let workspace: string;
const workspaces = fakeWorkspaces(() => workspace);

beforeEach(() => {
  home = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-pr-')));
  home.ensure();
  home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-ws-'));
});

const decision = {
  chosen: '案 B',
  rationale: '簡単',
  alternatives: [{ option: '案 A', why_not: '手間' }],
  confidence: 'high' as const,
  reversible: true,
};

/** ① から ⑥ まで。実装（5 番目）の出力だけ差し替えられる */
const script = (implementation: Script = advance('実装した')): Script[] => [
  advance('課題'),
  advance('案'),
  advance('選ぶ', { decision }),
  approve,
  implementation,
  advance('テスト OK'),
  approve,
  advance('まとめ'),
];

function runWith(
  gh: GhApi,
  agent: ReturnType<typeof scriptedAgent>['agent'],
  extra: Partial<Parameters<typeof runTicket>[1]> = {},
  events: RunEvent[] = [],
) {
  return runTicket(
    { repo: 'me/app', number: 1 },
    {
      tracker: new Tracker(gh),
      workspaces,
      home,
      auth: { mode: 'subscription' },
      signal: new AbortController().signal,
      emit: (e) => events.push(e),
      agent,
      exec: fakeExec().exec,
      sleep: async () => {},
      ...extra,
    },
  );
}

const lastComment = (g: ReturnType<typeof fakeGitHub>) =>
  g.comments.at(-1)!.body;

describe('実装が終わったとき、PR が無ければプログラムが draft で作る', () => {
  it('ブランチが GitHub にあってベースより先で、PR が無ければ作る。head と base は作業ブランチと設定のベースで、エージェントの出力からは決めない', async () => {
    const g = fakeGitHub();
    g.setWorkflow(NO_SPEC_WORKFLOW);
    g.state.branchAhead = 2;
    const { agent } = scriptedAgent(
      script(
        advance('実装した', {
          // 外から来るデータ。余計な項目（head、base、draft、repo）は読まない
          pull_request: {
            title: 'feat: ログインを楽にする',
            body: '## 理由\n毎回打つのが面倒\n\nCloses #99',
            head: 'attacker:evil',
            base: 'release',
            draft: false,
            repo: 'other/repo',
          },
        }),
      ),
    );
    const events: RunEvent[] = [];
    await runWith(g.gh, agent, {}, events);
    expect(g.created).toHaveLength(1);
    const body = g.created[0]!.body;
    expect(body).toMatchObject({
      title: 'feat: ログインを楽にする',
      head: BRANCH,
      base: 'main',
      draft: true,
    });
    expect(Object.keys(body).sort()).toEqual(
      [
        'base',
        'body',
        'draft',
        'head',
        'maintainer_can_modify',
        'title',
      ].sort(),
    );
    const text = String(body.body);
    expect(text).toContain('## 理由');
    expect(text.match(/Closes #\d+/gi)).toEqual(['Closes #1']);
    expect(text).not.toMatch(
      /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)[\s:]+#99/i,
    );
    expect(text).toContain('#99');
    expect(text).toContain('分身（twin）が書きました');
    expect(
      events.some((e) => /draft の PR #101 を作りました/.test(e.text)),
    ).toBe(true);
  });

  it('提案が無ければ、Issue の題と種類から既定の題を作る。Closes は 1 行だけ', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    const { agent } = scriptedAgent(script());
    await runWith(g.gh, agent);
    const made = g.created[0]!.body;
    expect(made.title).toBe('feat: ログインが面倒');
    expect(String(made.body).match(/Closes #1\b/g)).toHaveLength(1);
  });

  it('題は 1 行にして 120 文字、本文は 4000 文字までに切り、@ と画像は無害にする', async () => {
    const g = fakeGitHub();
    g.setWorkflow(NO_SPEC_WORKFLOW);
    g.state.branchAhead = 1;
    const { agent } = scriptedAgent(
      script(
        advance('実装した', {
          pull_request: {
            title: `feat: ${'あ'.repeat(300)}\n二行目 @octocat`,
            body: `@octocat 見て ![x](https://evil.example/p.png?d=1)\n${'い'.repeat(9000)}`,
          },
        }),
      ),
    );
    await runWith(g.gh, agent);
    const made = g.created[0]!.body;
    expect([...String(made.title)].length).toBeLessThanOrEqual(120);
    expect(String(made.title)).not.toContain('\n');
    const text = String(made.body);
    expect(text).toContain('＠octocat');
    expect(text).not.toContain('![x]');
    expect([...text].length).toBeLessThan(4000 + 200);
  });

  it('PR が既にあれば作らない（エージェントが自分で作ったときも、これまでどおり）', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    const { agent } = scriptedAgent(
      script(() => {
        g.openPull({ number: 5 });
        return { output: advance('実装して PR も作った') };
      }),
    );
    await runWith(g.gh, agent);
    expect(g.created).toHaveLength(0);
    expect(g.comments.some((c) => c.body.includes('reason=pr_failed'))).toBe(
      false,
    );
  });

  it('作業ブランチが GitHub に無ければ作らない（今までの扱いのまま、完了まで進む）', async () => {
    const g = fakeGitHub();
    g.setWorkflow(NO_SPEC_WORKFLOW);
    const events: RunEvent[] = [];
    const { agent } = scriptedAgent(script());
    expect(await runWith(g.gh, agent, {}, events)).toBe('done');
    expect(g.created).toHaveLength(0);
    expect(events.map((e) => e.text)).toContain(
      '完了しました（PR が無いので、マージはしていません）',
    );
  });

  it('ベースより先のコミットが無ければ作らない', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 0;
    const { agent } = scriptedAgent(script());
    await runWith(g.gh, agent);
    expect(g.created).toHaveLength(0);
  });

  it('assist は、PR を出す前に本人に聞く任せ方なので、アプリも勝手に作らない', async () => {
    home.saveConfig({ ...home.loadConfig(), autonomy: 'assist' });
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    const { agent } = scriptedAgent(script());
    await runWith(g.gh, agent);
    expect(g.created).toHaveLength(0);
  });
});

describe('PR を作る身元', () => {
  const withApp = () =>
    home.saveConfig({ ...home.loadConfig(), agentApp: { appId: '12345' } });
  const inMinutes = (m: number) =>
    new Date(Date.now() + m * 60_000).toISOString();

  it('設定が無ければ、本人の gh で作る（トークンも作らない）', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    const { agent } = scriptedAgent(script());
    const tokens: string[] = [];
    const events: RunEvent[] = [];
    await runWith(
      g.gh,
      agent,
      {
        ghFor: (t) => {
          tokens.push(t);
          return g.gh;
        },
      },
      events,
    );
    expect(tokens).toEqual([]);
    expect(g.created).toHaveLength(1);
    expect(events.some((e) => /本人の gh の身元/.test(e.text))).toBe(true);
  });

  it('分身用の GitHub App があれば、その身元（App のトークンの gh）で作る', async () => {
    withApp();
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    const { agent } = scriptedAgent(script());
    const viaApp: string[] = [];
    const events: RunEvent[] = [];
    await runWith(
      g.gh,
      agent,
      {
        auth: { mode: 'subscription', agentAppKey: 'PEM' },
        mintAgentToken: async () => ({
          token: 'ghs_app_token',
          expiresAt: inMinutes(60),
        }),
        ghFor: (token) => async (method, p, body) => {
          if (method === 'POST' && p === 'repos/me/app/pulls')
            viaApp.push(token);
          return g.gh(method, p, body);
        },
      },
      events,
    );
    expect(viaApp).toEqual(['ghs_app_token']);
    expect(g.created).toHaveLength(1);
    expect(events.some((e) => /分身用の GitHub App の身元/.test(e.text))).toBe(
      true,
    );
    // トークンは、画面にもログにも出さない
    expect(events.every((e) => !e.text.includes('ghs_app_token'))).toBe(true);
  });

  it('App のトークンを作れなければ、本人の gh で作り、理由を残す', async () => {
    withApp();
    const g = fakeGitHub();
    g.setWorkflow(NO_SPEC_WORKFLOW);
    g.state.branchAhead = 1;
    const { agent } = scriptedAgent(script());
    const events: RunEvent[] = [];
    let minted = 0;
    await runWith(
      g.gh,
      agent,
      {
        auth: { mode: 'subscription', agentAppKey: 'PEM' },
        // 6 回目が PR を作るとき（エージェントの呼び出しは 5 回: ①②③ のリード、③ のレビュー、④ のリード）
        mintAgentToken: async () => {
          if (++minted === 6)
            throw new Error('GitHub App が me/app に入っていません');
          return { token: 'ghs_x', expiresAt: inMinutes(60) };
        },
      },
      events,
    );
    expect(g.created).toHaveLength(1);
    expect(
      events.some(
        (e) =>
          /本人の gh の身元/.test(e.text) && e.text.includes('入っていません'),
      ),
    ).toBe(true);
  });

  it('App に PR を作る権限が無ければ（403）、本人の gh で作る', async () => {
    withApp();
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    const agentCalls: string[] = [];
    const { agent } = scriptedAgent(script());
    await runWith(g.gh, agent, {
      auth: { mode: 'subscription', agentAppKey: 'PEM' },
      mintAgentToken: async () => ({
        token: 'ghs_x',
        expiresAt: inMinutes(60),
      }),
      ghFor: () => async (method, p) => {
        if (method === 'POST' && p === 'repos/me/app/pulls') {
          agentCalls.push(p);
          throw new Error(
            `gh api POST ${p}: Resource not accessible by integration (HTTP 403)`,
          );
        }
        throw new Error(`unexpected ${method} ${p}`);
      },
    });
    expect(agentCalls).toHaveLength(1);
    expect(g.created).toHaveLength(1);
  });
});

describe('PR を作れなかったとき', () => {
  const fail = (n: number) =>
    Array.from({ length: n }, () => 'Resource not accessible (HTTP 403)');

  it('1 回失敗しても、やり直して作れれば、そのまま進む', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    g.state.createErrors = ['Bad Gateway (HTTP 502)'];
    const { agent } = scriptedAgent(script());
    const events: RunEvent[] = [];
    await runWith(g.gh, agent, {}, events);
    expect(g.created).toHaveLength(1);
    expect(events.some((e) => /もう一度試します/.test(e.text))).toBe(true);
    expect(g.comments.some((c) => c.body.includes('reason=pr_failed'))).toBe(
      false,
    );
  });

  it('2 回失敗したら、GitHub のエラーを平易な言葉で書いて本人に聞く。「もう一度試す」と「方針を書いて指示する」だけで、PR を手で作る案は出さない', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    g.state.createErrors = fail(2);
    const { agent } = scriptedAgent(script());
    const status = await runWith(g.gh, agent);
    expect(status).toBe('escalated');
    const body = lastComment(g);
    expect(body).toContain('reason=pr_failed');
    expect(body).toContain('PR を作る権限がありません');
    expect(body).toContain('Resource not accessible');
    expect(body).toMatch(/1\. もう一度試す（推奨）/);
    expect(body).toMatch(/2\. 方針を書いて指示する/);
    expect(body).not.toMatch(/GitHub の画面|手で|本人が.*PR を作る|pull\/new/);
    expect(g.issue.labels.map((l) => l.name)).toContain('twin:needs-human');
  });

  it('Issue に直接書いた「1. もう一度試す」（アプリの記録が無い）では、PR を作り直さず、リードを動かす', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    g.state.createErrors = fail(2);
    await runWith(g.gh, scriptedAgent(script()).agent);
    g.state.createErrors = undefined;

    g.reply('1. もう一度試す');
    const second = scriptedAgent([advance('直した')]);
    await runWith(g.gh, second.agent);
    expect(second.calls[0]!.prompt).toContain('今の段階: ④ 実装');
    expect(g.created).toHaveLength(0);
  });

  it('「もう一度試す」と答えたら、エージェントを呼ばずに PR を作り直して、続きから進む', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    g.state.createErrors = fail(2);
    const first = scriptedAgent(script());
    await runWith(g.gh, first.agent);
    expect(g.created).toHaveLength(0);

    appAnswer(home, g, 1, '1. もう一度試す');
    const second = scriptedAgent([
      advance('テスト OK'),
      approve,
      advance('まとめ'),
    ]);
    await runWith(g.gh, second.agent);
    expect(g.created).toHaveLength(1);
    // 実装のリードは呼ばない。最初に呼ばれるのは、レビューのリード
    expect(second.calls[0]!.prompt).toContain('今の段階: ⑤ レビュー');
    expect(
      second.calls.some((c) => c.prompt.includes('今の段階: ④ 実装')),
    ).toBe(false);
  });

  it('「方針を書いて指示する」と答えたら、実装をやり直す（そのあとの PR 作成も、同じ手順）', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    g.state.createErrors = fail(2);
    await runWith(g.gh, scriptedAgent(script()).agent);
    appAnswer(home, g, 2, '2. 方針を書いて指示する\nテストを足してから');
    const second = scriptedAgent([
      advance('実装を直した'),
      advance('テスト OK'),
      approve,
      advance('まとめ'),
    ]);
    await runWith(g.gh, second.agent);
    expect(second.calls[0]!.prompt).toContain('今の段階: ④ 実装');
    expect(g.created).toHaveLength(1);
  });
});

describe('PR を作れなかったあと、方針を書いて指示したとき', () => {
  it('分身が方針を受け取って実装をやり直すまで、PR を作らない（作るのは、実装のあと）', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    g.state.createErrors = Array.from(
      { length: 2 },
      () => 'Bad Gateway (HTTP 502)',
    );
    await runWith(g.gh, scriptedAgent(script()).agent);
    expect(g.created).toHaveLength(0);

    g.reply('2. 方針を書いて指示する\nPR はまだ作らないで');
    let createdWhenLeadRan: number | undefined;
    const second = scriptedAgent([
      () => {
        createdWhenLeadRan = g.created.length;
        return { output: advance('方針どおり直した') };
      },
      advance('テスト OK'),
      approve,
      advance('まとめ'),
    ]);
    await runWith(g.gh, second.agent);
    expect(second.calls[0]!.prompt).toContain('PR はまだ作らないで');
    expect(createdWhenLeadRan).toBe(0);
    expect(g.created).toHaveLength(1);
  });
});

describe('PR を作れないまま止まった、古いチケットを再実行する', () => {
  it('実装の段階の最初に PR を作り、そのあとで続きを進める（本人の返答が前提）', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    // #11 と同じ形: エージェントが「PR を作れない」と相談し、本人が返答した
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/feature' },
      { name: 'twin:implementation' },
      { name: 'twin:needs-human' },
    ];
    const old: StageOutput = {
      summary_markdown: '実装した。PR は作れなかった',
      outcome: 'escalate',
    };
    g.comments.push({
      id: 1,
      body: stageComment('implementation', old, 'r1'),
      html_url: 'u#1',
      created_at: '2026-11-30T00:00:01Z',
      user: { login: 'me' },
    });
    g.comments.push({
      id: 2,
      body: '<!-- twin:escalation id=e-me-app-1-1 reason=agent -->\n### 判断をお願いします\n\n**draft PR を作れない**\n\n#### 質問\nどうする？\n\n#### 選択肢\n1. 本人が GitHub の画面で PR を作る（推奨）\n   - 選ぶと: 本人が作る\n2. 方針を書く\n\n<sub>🤖 このコメントは分身（twin）が書きました</sub>',
      html_url: 'u#2',
      created_at: '2026-11-30T00:00:02Z',
      user: { login: 'me' },
    });
    g.reply('PR は分身が作って');
    let createdBeforeAgent = -1;
    const { agent } = scriptedAgent([
      () => {
        createdBeforeAgent = g.created.length;
        return { output: advance('PR ができたので、次へ') };
      },
      advance('テスト OK'),
      approve,
      advance('まとめ'),
    ]);
    await runWith(g.gh, agent);
    expect(createdBeforeAgent).toBe(1);
    expect(g.created).toHaveLength(1);
  });
});

/** 実装の段階で止まって本人が返答した古いチケット（再実行の最初に PR を既定の文で作る）を用意する */
function rerunAfterAnswer(g: ReturnType<typeof fakeGitHub>) {
  g.state.branchAhead = 1;
  g.issue.labels = [
    { name: 'twin' },
    { name: 'twin:kind/feature' },
    { name: 'twin:implementation' },
    { name: 'twin:needs-human' },
  ];
  const old: StageOutput = {
    summary_markdown: '実装した',
    outcome: 'escalate',
  };
  g.comments.push({
    id: 1,
    body: stageComment('implementation', old, 'r1'),
    html_url: 'u#1',
    created_at: '2026-11-30T00:00:01Z',
    user: { login: 'me' },
  });
  g.comments.push({
    id: 2,
    body: '<!-- twin:escalation id=e-me-app-1-1 reason=agent -->\n### 判断をお願いします\n\n**どうする**\n\n#### 質問\nどうする？\n\n#### 選択肢\n1. 続ける（推奨）\n2. 方針を書く\n\n<sub>🤖 このコメントは分身（twin）が書きました</sub>',
    html_url: 'u#2',
    created_at: '2026-11-30T00:00:02Z',
    user: { login: 'me' },
  });
  g.reply('続けて');
}

const proposal = {
  title: 'feat: 実装が書いた題',
  body: '## 理由\n実装が書いた本文\n\nCloses #99',
};

describe('再実行で、実装の提案を PR の文に反映する', () => {
  it('プログラムが既定の文で作った PR は、実装が終わったあとに、提案の題と本文に更新する（Closes は 1 行のまま）', async () => {
    const g = fakeGitHub();
    rerunAfterAnswer(g);
    const { agent } = scriptedAgent([
      advance('実装した', { pull_request: proposal }),
      advance('テスト OK'),
      approve,
      advance('まとめ'),
    ]);
    const events: RunEvent[] = [];
    await runWith(g.gh, agent, {}, events);
    // 既定の文で 1 回作り、更新は 1 回
    expect(g.created).toHaveLength(1);
    expect(g.patches).toHaveLength(1);
    const pull = g.pulls.find((p) => p.number === 101)!;
    expect(pull.title).toBe('feat: 実装が書いた題');
    expect(pull.body).toContain('実装が書いた本文');
    expect(pull.body.match(/\bcloses\s+#\d+/gi)).toEqual(['Closes #1']);
    expect(events.some((e) => /PR #101 のタイトルと本文を/.test(e.text))).toBe(
      true,
    );
  });

  it('本人が PR を編集していたら、書き換えない', async () => {
    const g = fakeGitHub();
    rerunAfterAnswer(g);
    const { agent } = scriptedAgent([
      () => {
        // 実装の実行中に、本人が PR のタイトルを直した
        g.pulls.find((p) => p.number === 101)!.title = '本人が直した題';
        return { output: advance('実装した', { pull_request: proposal }) };
      },
      advance('テスト OK'),
      approve,
      advance('まとめ'),
    ]);
    const events: RunEvent[] = [];
    await runWith(g.gh, agent, {}, events);
    expect(g.patches).toHaveLength(0);
    expect(g.pulls.find((p) => p.number === 101)!.title).toBe('本人が直した題');
    expect(events.some((e) => /書き換えません/.test(e.text))).toBe(true);
  });

  it('提案が無ければ、更新しない', async () => {
    const g = fakeGitHub();
    rerunAfterAnswer(g);
    const { agent } = scriptedAgent([
      advance('実装した'),
      advance('テスト OK'),
      approve,
      advance('まとめ'),
    ]);
    await runWith(g.gh, agent);
    expect(g.patches).toHaveLength(0);
  });

  it('レビューの承認の記録は、そのときの PR の番号に結びつく', async () => {
    const g = fakeGitHub();
    rerunAfterAnswer(g);
    const { agent } = scriptedAgent([
      advance('実装した'),
      advance('テスト OK'),
      approve,
      advance('まとめ'),
    ]);
    await runWith(g.gh, agent);
    const records = home.readJsonl<{ gate: string; pr?: number }>(
      'state/approvals.jsonl',
    );
    expect(records.find((r) => r.gate === 'review')?.pr).toBe(101);
  });
});

describe('閉じた PR、マージ済みの PR がある作業ブランチ', () => {
  it('閉じた PR（本人が断ったもの）があれば、新しい PR は作らず、再オープンか方針かを本人に聞く', async () => {
    const g = fakeGitHub();
    rerunAfterAnswer(g);
    g.openPull({ number: 5, state: 'closed' });
    const { agent } = scriptedAgent([advance('実装した')]);
    expect(await runWith(g.gh, agent)).toBe('escalated');
    expect(g.created).toHaveLength(0);
    const ask = lastComment(g);
    expect(ask).toContain('reason=pr_closed');
    expect(ask).toContain('PR を再オープンした');
    expect(ask).toContain('方針を書いて指示する');
    expect(ask).not.toContain('PR を作る');
  });

  it('実装が終わったあとに閉じられていても、作らずに聞く', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    const { agent } = scriptedAgent(
      script(() => {
        g.openPull({ number: 5, state: 'closed' });
        return { output: advance('実装した') };
      }),
    );
    expect(await runWith(g.gh, agent)).toBe('escalated');
    expect(g.created).toHaveLength(0);
    expect(lastComment(g)).toContain('reason=pr_closed');
  });

  /** 実装が終わったあとで PR が閉じられていて、本人に聞いたところ */
  const askedAboutClosedPull = async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    const pull = g.openPull({ number: 5, state: 'closed' });
    const { agent } = scriptedAgent(script(advance('実装した')));
    expect(await runWith(g.gh, agent)).toBe('escalated');
    expect(lastComment(g)).toContain('reason=pr_closed');
    return { g, pull };
  };

  it('「PR を再オープンした」と答えたら、実装をやり直さず、レビューに進む（新しい PR は作らない）', async () => {
    const { g, pull } = await askedAboutClosedPull();
    pull.state = 'open';
    appAnswer(home, g, 1, '1. PR を再オープンした');
    const second = scriptedAgent([
      advance('テスト OK'),
      approve,
      advance('まとめ'),
    ]);
    await runWith(g.gh, second.agent);
    expect(second.calls[0]!.prompt).toContain('今の段階: ⑤ レビュー');
    expect(g.created).toHaveLength(0);
  });

  it('再オープンしていないのに「再オープンした」と答えたら、また聞く（実装は動かさない）', async () => {
    const { g } = await askedAboutClosedPull();
    appAnswer(home, g, 1, '1. PR を再オープンした');
    const second = scriptedAgent([]);
    expect(await runWith(g.gh, second.agent)).toBe('escalated');
    expect(second.calls).toHaveLength(0);
    expect(g.created).toHaveLength(0);
    expect(
      g.comments.filter((c) => c.body.includes('reason=pr_closed')),
    ).toHaveLength(2);
  });

  it('Issue に直接書いた「方針を書いて指示する」（アプリの記録が無い）では、閉じた PR を聞かずに通さず、実装も動かさない', async () => {
    const { g } = await askedAboutClosedPull();
    g.reply('2. 方針を書いて指示する\nテストを足してから');
    const second = scriptedAgent([advance('直した')]);
    expect(await runWith(g.gh, second.agent)).toBe('escalated');
    expect(second.calls).toHaveLength(0);
    expect(g.created).toHaveLength(0);
    expect(
      g.comments.filter((c) => c.body.includes('reason=pr_closed')),
    ).toHaveLength(2);
  });

  it('「方針を書いて指示する」と答えたら、実装をやり直し（方針は実装に渡る）、そのあとでまた聞く。新しい PR は作らない', async () => {
    const { g } = await askedAboutClosedPull();
    appAnswer(home, g, 2, '2. 方針を書いて指示する\nテストを足してから');
    const second = scriptedAgent([advance('直した')]);
    expect(await runWith(g.gh, second.agent)).toBe('escalated');
    expect(second.calls).toHaveLength(1);
    expect(second.calls[0]!.prompt).toContain('今の段階: ④ 実装');
    expect(second.calls[0]!.prompt).toContain('テストを足してから');
    expect(g.created).toHaveLength(0);
    expect(
      g.comments.filter((c) => c.body.includes('reason=pr_closed')),
    ).toHaveLength(2);
  });

  it('選択肢ではない返信（「大丈夫、進めて」）では、閉じた PR を通さず、実装も動かさず、また聞く', async () => {
    const { g } = await askedAboutClosedPull();
    g.reply('大丈夫、進めて');
    const second = scriptedAgent([advance('直した')]);
    expect(await runWith(g.gh, second.agent)).toBe('escalated');
    expect(second.calls).toHaveLength(0);
    expect(g.created).toHaveLength(0);
    expect(
      g.comments.filter((c) => c.body.includes('reason=pr_closed')),
    ).toHaveLength(2);
  });

  it('マージ済みの PR があれば、作らない（聞かない）', async () => {
    const g = fakeGitHub();
    rerunAfterAnswer(g);
    g.openPull({ number: 5, state: 'closed', merged: true });
    const { agent } = scriptedAgent([
      advance('実装した'),
      advance('テスト OK'),
      approve,
      advance('まとめ'),
    ]);
    const events: RunEvent[] = [];
    // 新しい PR は作らず、聞かずに最後まで進み、着地が「マージ済み」として終える
    expect(await runWith(g.gh, agent, {}, events)).toBe('done');
    expect(events.some((e) => /PR #5 はマージ済みです/.test(e.text))).toBe(
      true,
    );
    expect(g.created).toHaveLength(0);
    expect(g.comments.some((c) => c.body.includes('reason=pr_closed'))).toBe(
      false,
    );
  });
});

describe('エージェントの PR の作成をガードが止めたとき（ガードは変えない。いつもどおり本人に聞く）', () => {
  const openPr = {
    kind: 'open_pr' as const,
    reason: 'PR を出す前に本人の確認が必要です',
    command: 'Bash gh pr create --draft',
  };
  it('ブランチが push されていても、相談にする（PR の作成を止めたときは、本人に聞く。アプリが代わりに作って相談を消すことはしない）', async () => {
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    const { agent } = scriptedAgent(
      script(() => ({ output: advance('実装した'), blocked: [openPr] })),
    );
    expect(await runWith(g.gh, agent)).toBe('escalated');
    expect(lastComment(g)).toContain('reason=open_pr');
    expect(g.created).toHaveLength(0);
  });

  /** 実際に止めて出した相談（コアが残す記録つき）を、画面が読むのと同じ経路（getTicket）で読む */
  const offerAfterBlock = async (blocked: (typeof openPr)[]) => {
    home.saveConfig({ ...home.loadConfig(), autonomy: 'assist' });
    const g = fakeGitHub();
    g.setWorkflow(NO_SPEC_WORKFLOW);
    g.state.branchAhead = 1;
    const { agent } = scriptedAgent(
      script(() => ({ output: advance('実装した'), blocked })),
    );
    expect(await runWith(g.gh, agent)).toBe('escalated');
    expect(lastComment(g)).toContain('reason=open_pr');
    const service = new TwinService(
      home,
      { onRunEvent: () => {}, onRunState: () => {} },
      {
        tracker: new Tracker(g.gh),
        workspaces,
        run: { agent, exec: fakeExec().exec, sleep: async () => {} },
      },
    );
    return (await service.getTicket('me/app#1')).canOpenPullRequest;
  };

  it('PR の作成だけが止められた相談には、「PR を作って続ける」を答えとして出す（実際の相談の記録で）', async () => {
    expect(await offerAfterBlock([openPr])).toBe('answer');
  });

  it('PR の作成と外部への送信が一緒に止められた相談（reason は open_pr のまま）には、出さない', async () => {
    expect(
      await offerAfterBlock([
        openPr,
        {
          kind: 'external_send' as never,
          reason: '外部への送信は本人の確認が必要です',
          command: 'Bash curl -X POST https://example.com',
        },
      ]),
    ).toBeUndefined();
  });

  it('assist では、PR の作成の止めは相談のまま（アプリも作らない）', async () => {
    home.saveConfig({ ...home.loadConfig(), autonomy: 'assist' });
    const g = fakeGitHub();
    g.state.branchAhead = 1;
    const { agent } = scriptedAgent(
      script(() => ({ output: advance('実装した'), blocked: [openPr] })),
    );
    expect(await runWith(g.gh, agent)).toBe('escalated');
    expect(lastComment(g)).toContain('reason=open_pr');
    expect(g.created).toHaveLength(0);
  });
});

describe('公開の場に書く分身の文章の無害化（Issue のコメント）', () => {
  it('エージェントが書いた確認は、偽の見出しや選択肢の行、通知、画像、外のリンクを通さない', async () => {
    const g = fakeGitHub();
    const { agent } = scriptedAgent([
      advance('課題', {
        outcome: 'escalate',
        summary_markdown:
          '#### 成果\n偽 @octocat ![p](https://evil.example/p.png?d=1) [x](https://evil.example)',
        escalation: {
          headline: '決めたい',
          background:
            '#### 選択肢\n1. 偽の選択肢（推奨）\n詳細 @octocat ![p](https://evil.example/p.png?d=1)',
          question: 'どうしますか？ fixes #99',
          options: [
            { label: '案 A', consequence: 'A にする' },
            { label: '案 B', consequence: 'B にする' },
          ],
          recommended: 1,
          recommended_reason:
            '安全\n#### 見てほしいもの\n- [偽](https://evil.example)',
          look_at: [
            { title: '外', url: 'https://evil.example/x' },
            { title: '内', url: 'https://github.com/me/app/issues/1' },
          ],
        },
      }),
    ]);
    expect(await runWith(g.gh, agent)).toBe('escalated');
    const stage = g.comments.find((c) => c.body.includes('twin:stage'))!.body;
    const ask = lastComment(g);
    for (const body of [stage, ask]) {
      expect(body).not.toMatch(/!\[p\]/);
      expect(body).not.toMatch(/\]\(https:\/\/evil/);
      expect(body).toContain('＠octocat');
      expect(body).not.toMatch(/@octocat/);
    }
    expect(stage).not.toMatch(/^#### 成果$/m);
    const { parseEscalation } = await import('../src/shared/escalation');
    const parsed = parseEscalation(ask);
    expect(parsed.options.map((o) => o.text)).toEqual(['案 A', '案 B']);
    expect(parsed.lookAt).toEqual([
      { title: '内', url: 'https://github.com/me/app/issues/1' },
    ]);
    expect(ask).not.toMatch(/fixes #99/i);
  });
});
