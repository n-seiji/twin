import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TwinHome } from '../src/core/home';
import { TwinService } from '../src/core/service';
import { Tracker } from '../src/core/tracker';
import { fakeExec, fakeGitHub, fakeWorkspaces, scriptedAgent } from './helpers';

const escalation = (reason: string) =>
  `<!-- twin:escalation id=e-me-app-1-1 reason=${reason} -->\n### 判断をお願いします\n\n**draft PR を作れない**\n\n#### 質問\nどうする？\n\n#### 選択肢\n1. 本人が GitHub の画面で PR を作る（推奨）\n2. 方針を書く\n\n<sub>🤖 このコメントは分身（twin）が書きました</sub>`;

function setup(
  o: {
    labels?: string[];
    branchAhead?: number;
    pull?: boolean;
    author?: string;
    /** いまの確認の reason（相談の記録と印に書く） */
    reason?: string;
    /** 相談の記録に足す値（許可を求めた操作など） */
    consultation?: Record<string, unknown>;
    /** 止めた操作の記録（許可の申し出）を残す */
    denial?: boolean;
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
    body: escalation(o.reason ?? 'agent'),
    html_url: 'u#1',
    created_at: '2026-11-30T00:00:01Z',
    user: { login: 'me' },
  });
  const home = new TwinHome(
    fs.mkdtempSync(path.join(os.tmpdir(), 'twin-rpc-')),
  );
  home.ensure();
  home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
  // 分身の本体が相談を出したときに残す記録（いまの確認の種類は、コメントの文面ではなく、この記録から決まる）
  if (o.reason !== 'none')
    home.appendJsonl('state/consultations.jsonl', {
      ticket: 'me/app#1',
      commentId: 1,
      reason: o.reason ?? 'agent',
      ...o.consultation,
    });
  if (o.denial)
    home.appendJsonl('state/denials.jsonl', {
      ticket: 'me/app#1',
      commentId: 1,
      escalationId: 'e-me-app-1-1',
    });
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
  return { g, service, calls, home };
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
    expect(state.active).toEqual([{ ticket: 'me/app#1', phase: 'running' }]);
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
  it('返答待ちの実装で、ブランチが先にあって PR が無いときだけ出る。分身が書いた確認は replaces（答えの代わり）', async () => {
    const yes = setup();
    expect((await yes.service.getTicket('me/app#1')).canOpenPullRequest).toBe(
      'replaces',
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

  it.each(['pr_failed', 'open_pr'])(
    'PR を作ることが答えの相談（%s）は answer',
    async (reason) => {
      const { service } = setup({
        reason,
        consultation: { kinds: ['open_pr'] },
      });
      expect((await service.getTicket('me/app#1')).canOpenPullRequest).toBe(
        'answer',
      );
    },
  );

  it.each([
    ['マージの確認', { reason: 'merge' }],
    ['作業用のコピーが汚れているという確認', { reason: 'review_blocked' }],
    ['上限に達した許可の依頼', { reason: 'request_cap' }],
    [
      '許可を求められた操作の確認（external_send）',
      {
        reason: 'external_send',
        consultation: { requested: ['abc'], operations: [] },
      },
    ],
    [
      'PR の作成と外部への送信が一緒に止められた確認（reason は open_pr）',
      {
        reason: 'open_pr',
        consultation: { kinds: ['open_pr', 'external_send'] },
      },
    ],
    [
      '許可の申し出（止めた操作の記録）がある確認',
      { reason: 'agent', denial: true },
    ],
    [
      '許可を求めた操作の記録がある、分身が書いた確認',
      { reason: 'agent', consultation: { requested: ['abc'] } },
    ],
    ['相談の記録が無い確認（古い確認、別の Mac）', { reason: 'none' }],
  ] as const)('%s には出さない（答えを捨てない）', async (_n, o) => {
    const { service, g } = setup(o as Parameters<typeof setup>[0]);
    expect(
      (await service.getTicket('me/app#1')).canOpenPullRequest,
    ).toBeUndefined();
    await expect(
      service.openPullRequestAndContinue('me/app#1', auth),
    ).rejects.toThrow(/PR を作って続けられません/);
    expect(g.created).toHaveLength(0);
    expect(g.comments).toHaveLength(1);
  });

  it('閉じた PR、マージ済みの PR があるときは出さず、作らない', async () => {
    for (const closed of [
      { state: 'closed' as const },
      { state: 'closed' as const, merged: true },
    ]) {
      const { service, g } = setup();
      g.openPull({ number: 5, ...closed });
      expect(
        (await service.getTicket('me/app#1')).canOpenPullRequest,
      ).toBeUndefined();
      await expect(
        service.openPullRequestAndContinue('me/app#1', auth),
      ).rejects.toThrow(closed.merged ? /マージ済み/ : /閉じられています/);
      expect(g.created).toHaveLength(0);
    }
  });
});

describe('openPullRequestAndContinue の実行の枠', () => {
  it('2 回続けて呼んでも、PR は 1 つだけ。2 回目は実行中として断る', async () => {
    const { g, service } = setup();
    const first = service.openPullRequestAndContinue('me/app#1', auth);
    const second = service.openPullRequestAndContinue('me/app#1', auth);
    await expect(second).rejects.toThrow(/実行中/);
    await first;
    expect(g.created).toHaveLength(1);
  });

  it('失敗したら枠を空ける（続けて試せる）', async () => {
    const { g, service } = setup();
    g.state.createErrors = ['Forbidden (HTTP 403)', 'Forbidden (HTTP 403)'];
    await expect(
      service.openPullRequestAndContinue('me/app#1', auth),
    ).rejects.toThrow(/PR を作る権限がありません/);
    expect(service.state().active).toEqual([]);
    await service.openPullRequestAndContinue('me/app#1', auth);
    expect(g.created).toHaveLength(1);
  });
});
