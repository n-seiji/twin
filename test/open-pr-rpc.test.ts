import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TwinHome } from '../src/core/home';
import { TwinService } from '../src/core/service';
import { Tracker } from '../src/core/tracker';
import { fakeExec, fakeGitHub, fakeWorkspaces, scriptedAgent } from './helpers';

const ESCALATION =
  '<!-- twin:escalation id=e-me-app-1-1 reason=agent -->\n### 判断をお願いします\n\n**draft PR を作れない**\n\n#### 質問\nどうする？\n\n#### 選択肢\n1. 本人が GitHub の画面で PR を作る（推奨）\n2. 方針を書く\n\n<sub>🤖 このコメントは分身（twin）が書きました</sub>';

function setup(
  o: {
    labels?: string[];
    branchAhead?: number;
    pull?: boolean;
    author?: string;
  } = {},
) {
  const g = fakeGitHub();
  g.issue.labels = (
    o.labels ?? [
      'twin',
      'twin:kind/feature',
      'twin:implementation',
      'twin:needs-human',
    ]
  ).map((name) => ({ name }));
  if (o.author) g.issue.user.login = o.author;
  g.state.branchAhead = o.branchAhead ?? 1;
  if (o.pull) g.openPull({ number: 5 });
  g.comments.push({
    id: 1,
    body: ESCALATION,
    html_url: 'u#1',
    created_at: '2026-11-30T00:00:01Z',
    user: { login: 'me' },
  });
  const home = new TwinHome(
    fs.mkdtempSync(path.join(os.tmpdir(), 'twin-rpc-')),
  );
  home.ensure();
  home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
  const { agent, calls } = scriptedAgent([]);
  const service = new TwinService(
    home,
    { onRunEvent: () => {}, onRunState: () => {} },
    {
      tracker: new Tracker(g.gh),
      workspaces: fakeWorkspaces(() =>
        fs.mkdtempSync(path.join(os.tmpdir(), 'ws-')),
      ),
      run: { agent, exec: fakeExec().exec, sleep: async () => {} },
    },
  );
  return { g, service, calls };
}

const auth = { mode: 'subscription' as const };

describe('openPullRequestAndContinue', () => {
  it('実装の段階で返答待ちで、ブランチが先にあって PR が無ければ、PR を作り、PR を知らせる返答を書いて続ける', async () => {
    const { g, service } = setup();
    const state = await service.openPullRequestAndContinue('me/app#1', auth);
    expect(g.created).toHaveLength(1);
    expect(g.created[0]!.body).toMatchObject({
      head: 'twin/app-1',
      base: 'main',
      draft: true,
    });
    const reply = g.comments.at(-1)!;
    expect(reply.body).toContain('PR #101 を作成しました');
    // 本人の返答として読める（分身の署名が無い）
    expect(reply.body).not.toContain('分身（twin）が書きました');
    expect(state.running).toBe('me/app#1');
  });

  it.each([
    [
      '返答待ちではない',
      { labels: ['twin', 'twin:kind/feature', 'twin:implementation'] },
      /返答待ちではありません/,
    ],
    [
      '実装の段階ではない',
      {
        labels: [
          'twin',
          'twin:kind/feature',
          'twin:review',
          'twin:needs-human',
        ],
      },
      /実装の段階/,
    ],
    ['本人の Issue ではない', { author: 'mallory' }, /本人/],
  ] as const)('%s ときは断り、何も作らない', async (_n, o, message) => {
    const { g, service } = setup(o);
    await expect(
      service.openPullRequestAndContinue('me/app#1', auth),
    ).rejects.toThrow(message);
    expect(g.created).toHaveLength(0);
    expect(g.comments).toHaveLength(1);
  });

  it('作業ブランチが GitHub に無い、またはベースより先でなければ断る', async () => {
    for (const branchAhead of [undefined, 0]) {
      const { g, service } = setup();
      g.state.branchAhead = branchAhead;
      await expect(
        service.openPullRequestAndContinue('me/app#1', auth),
      ).rejects.toThrow(/PR は作れません/);
      expect(g.created).toHaveLength(0);
      expect(g.comments).toHaveLength(1);
    }
  });

  it('PR が既にあれば、作らずに断る', async () => {
    const { g, service } = setup({ pull: true });
    await expect(
      service.openPullRequestAndContinue('me/app#1', auth),
    ).rejects.toThrow(/PR はすでにあります（#5）/);
    expect(g.created).toHaveLength(0);
  });

  it('GitHub が作らせなかったときは、平易な理由で断り、返答は書かない', async () => {
    const { g, service } = setup();
    g.state.createErrors = ['Forbidden (HTTP 403)', 'Forbidden (HTTP 403)'];
    await expect(
      service.openPullRequestAndContinue('me/app#1', auth),
    ).rejects.toThrow(/PR を作る権限がありません/);
    expect(g.comments).toHaveLength(1);
  });

  it('知らない repo や形の違う id は断る（renderer からは id だけ）', async () => {
    const { service } = setup();
    await expect(
      service.openPullRequestAndContinue('other/repo#1', auth),
    ).rejects.toThrow(/repos にありません/);
    await expect(
      service.openPullRequestAndContinue('x; rm -rf /', auth),
    ).rejects.toThrow(/形式が違います/);
  });
});

describe('getTicket の canOpenPullRequest', () => {
  it('返答待ちの実装で、ブランチが先にあって PR が無いときだけ true', async () => {
    const yes = setup();
    expect((await yes.service.getTicket('me/app#1')).canOpenPullRequest).toBe(
      true,
    );

    const withPr = setup({ pull: true });
    expect(
      (await withPr.service.getTicket('me/app#1')).canOpenPullRequest,
    ).toBeUndefined();

    const noBranch = setup();
    noBranch.g.state.branchAhead = undefined;
    expect(
      (await noBranch.service.getTicket('me/app#1')).canOpenPullRequest,
    ).toBeUndefined();

    const review = setup({
      labels: ['twin', 'twin:kind/feature', 'twin:review', 'twin:needs-human'],
    });
    expect(
      (await review.service.getTicket('me/app#1')).canOpenPullRequest,
    ).toBeUndefined();
  });
});
