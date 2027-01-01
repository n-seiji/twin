import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { reviewComment, stageComment } from '../src/core/prompts';
import type { RunEvent } from '../src/shared/types';
import {
  BASE_SHA,
  HEAD_SHA,
  advance,
  approve,
  approveNeedsHuman,
  headAt,
  scriptedAgent,
} from './helpers';
import { labelsOf as labels, landingEnv, lastBody } from './landing-env';

const env = landingEnv();
const { setAutonomy, run, atLanding } = env;
const text = (events: RunEvent[]) => events.map((e) => e.text).join('\n');

describe('I1: PR のマージ先（base）を確かめる', () => {
  it('base が設定のベースブランチでなければ、dark でもマージせず、平易な言葉で聞く', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull({ base: { ref: 'develop' } });
    expect(await run(g.gh)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    const body = lastBody(g);
    expect(body).toContain('reason=merge_blocked');
    expect(body).toContain('マージ先が違う');
    expect(body).toContain('develop');
    expect(body).toContain('main');
  });

  it('「マージする」と答えたあとでも、base が違えばマージしない', async () => {
    setAutonomy('supervised');
    const g = atLanding();
    const pull = g.openPull();
    expect(await run(g.gh)).toBe('escalated');
    pull.base.ref = 'develop';
    env.answer(g, '1. マージする');
    expect(await run(g.gh)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(lastBody(g)).toContain('reason=merge_blocked');
  });

  it('作業ブランチ以外を head にした PR は、このチケットの PR にしない', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull({
      head: { ...headAt(HEAD_SHA), ref: 'someone-else' },
    });
    expect(await run(g.gh)).toBe('done');
    expect(g.merges).toHaveLength(0);
  });
});

describe('I2: 人が見る下限は GitHub から計算する', () => {
  it('変更の大きさは PR の additions と deletions から。ローカルの git の差分は見ない', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull({ additions: 5000, deletions: 100 });
    const ex = env.exec();
    expect(await run(g.gh, undefined, ex.exec)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(lastBody(g)).toContain('5100 行');
    expect(ex.calls.some((c) => c.startsWith('git diff'))).toBe(false);
  });

  it('ファイル数は changed_files から', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull({ changed_files: 80 });
    expect(await run(g.gh)).toBe('escalated');
    expect(lastBody(g)).toContain('80 個');
  });

  it('触れたパスは pulls/{n}/files から。100 件を超えても最後まで読む', async () => {
    setAutonomy('dark');
    const g = atLanding();
    const many = Array.from({ length: 100 }, (_, i) => `docs/${i}.md`);
    g.openPull({
      files: [...many, '.github/workflows/ci.yml'],
      changed_files: 5,
    });
    expect(await run(g.gh)).toBe('escalated');
    expect(lastBody(g)).toContain('.github/workflows/ci.yml');
  });

  it('改名は、元のパスが人が見る決まりのパスなら当たる', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull({
      files: [{ filename: 'docs/x.yml', previous_filename: '.github/ci.yml' }],
    });
    expect(await run(g.gh)).toBe('escalated');
    expect(lastBody(g)).toContain('.github/ci.yml');
  });

  it('大文字のパスでも当たる', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull({ files: ['SRC/CORE/GUARD.TS'] });
    expect(await run(g.gh)).toBe('escalated');
  });
});

/** ステージが review（実装のレビュー）で、これからレビュアーを動かすところの Issue */
function atReviewGate() {
  const g = env.gitHub();
  g.issue.labels = [
    { name: 'twin' },
    { name: 'twin:kind/bug' },
    { name: 'twin:review' },
  ];
  g.reply(stageComment('implementation', advance('実装した'), 'r1'));
  return g;
}

describe('I2: レビュアーの差分の基準（origin/<base>）を GitHub と突き合わせる', () => {
  it('同じなら、そのままレビューする', async () => {
    setAutonomy('dark');
    const g = atReviewGate();
    g.openPull();
    const { agent, calls } = scriptedAgent([advance('確かめた'), approve]);
    const ex = env.exec();
    await run(g.gh, agent, ex.exec);
    expect(calls[1]?.guard.readOnly).toBe(true);
    expect(ex.calls).not.toContain('git fetch origin main');
  });

  it('違えば 1 回 fetch して確かめ直し、揃えばレビューする', async () => {
    setAutonomy('dark');
    const g = atReviewGate();
    g.openPull();
    const { agent, calls } = scriptedAgent([advance('確かめた'), approve]);
    const ex = env.exec({
      originBase: '8'.repeat(40),
      afterFetchBase: BASE_SHA,
    });
    await run(g.gh, agent, ex.exec);
    expect(ex.calls.filter((c) => c === 'git fetch origin main')).toHaveLength(
      1,
    );
    expect(calls[1]?.guard.readOnly).toBe(true);
  });

  it('fetch しても違うなら、レビューせず本人に聞く', async () => {
    setAutonomy('dark');
    const g = atReviewGate();
    g.openPull();
    const { agent, calls } = scriptedAgent([advance('確かめた'), approve]);
    const ex = env.exec({ originBase: '8'.repeat(40) });
    expect(await run(g.gh, agent, ex.exec)).toBe('escalated');
    expect(calls).toHaveLength(1);
    expect(ex.calls.filter((c) => c === 'git fetch origin main')).toHaveLength(
      1,
    );
    expect(lastBody(g)).toContain('レビューの基準が GitHub と違う');
    expect(g.comments.some((c) => c.body.includes('twin:review '))).toBe(false);
  });

  it('作業用のコピーの HEAD が PR の先頭と違えば、レビューせず実装に戻して push させる。続けて起きたら本人に聞く', async () => {
    setAutonomy('dark');
    const g = atReviewGate();
    g.openPull({ head: headAt('2'.repeat(40)) });
    const { agent, calls } = scriptedAgent([
      advance('確かめた'),
      advance('push した'),
      advance('確かめた'),
      approve,
    ]);
    expect(await run(g.gh, agent)).toBe('escalated');
    // レビュー → 実装（push の指示つき）→ レビュー、の 3 回。レビュアーは動かない
    expect(calls).toHaveLength(3);
    expect(calls[1]?.prompt).toContain('push');
    expect(calls.every((c) => c.guard.readOnly !== true)).toBe(true);
    expect(lastBody(g)).toContain('作業用のコピーが PR と違う');
  });

  it('PR がまだ無いときは、PR との突き合わせはせず、基準だけを確かめる', async () => {
    setAutonomy('dark');
    const g = atReviewGate();
    const { agent, calls } = scriptedAgent([advance('確かめた'), approve]);
    await run(g.gh, agent);
    expect(calls[1]?.guard.readOnly).toBe(true);
  });
});

describe('I4: 未コミットの変更があるまま、レビューも着地もしない', () => {
  it('レビューの前: 実装に戻し、未コミットのパスを書いて渡す。レビュアーは動かさない', async () => {
    setAutonomy('dark');
    const g = atReviewGate();
    g.openPull();
    const { agent, calls } = scriptedAgent([
      advance('確かめた'),
      () => ({ ok: false, error: 'stop' }),
    ]);
    const ex = env.exec({ dirty: ' M src/a.ts\n?? scratch/out.txt\n' });
    await run(g.gh, agent, ex.exec);
    expect(ex.calls).toContain(
      'git status --porcelain --untracked-files=all --ignore-submodules=all',
    );
    expect(calls).toHaveLength(2);
    expect(calls[1]?.guard.readOnly).toBeFalsy();
    expect(calls[1]?.prompt).toContain('src/a.ts');
    expect(calls[1]?.prompt).toContain('scratch/out.txt');
    expect(labels(g)).toContain('twin:implementation');
  });

  it('着地の前: 未コミットの変更があれば、マージせず、確認も動かさず、本人に聞く', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    const ex = env.exec({
      dirty: '?? leak.txt\n',
      workflow: '---\nmerge:\n  verify: "true"\n---\n',
    });
    expect(await run(g.gh, undefined, ex.exec)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(lastBody(g)).toContain('reason=merge_blocked');
    expect(lastBody(g)).toContain('leak.txt');
    expect(ex.calls.some((c) => c.startsWith('git worktree add'))).toBe(false);
  });

  it('merge.verify は、承認した sha をチェックアウトした別の場所で動かし、終わったら片付ける', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    const out = path.join(env.workspace, '..', `cwd-${Date.now()}.txt`);
    const ex = env.exec({
      workflow: `---\nmerge:\n  verify: "pwd > ${out}"\n---\n`,
    });
    expect(await run(g.gh, undefined, ex.exec)).toBe('done');
    const add = ex.calls.find((c) =>
      c.startsWith('git worktree add --detach '),
    );
    expect(add).toBeDefined();
    const dir = (add as string).split(' ')[4] as string;
    expect(add).toBe(`git worktree add --detach ${dir} ${HEAD_SHA}`);
    expect(dir).not.toBe(env.workspace);
    // 一時ディレクトリは、サンドボックスのエージェントが書ける。確認の場所は、書けない TWIN_HOME の下に作る
    expect(dir.startsWith(env.home.file('state/verify') + path.sep)).toBe(true);
    // 片付けたあとなので、実パスではなく名前で比べる（/var と /private/var の違いを避ける）
    expect(path.basename(fs.readFileSync(out, 'utf8').trim())).toBe(
      path.basename(dir),
    );
    expect(ex.calls).toContain(`git worktree remove --force ${dir}`);
    expect(fs.existsSync(dir)).toBe(false);
    fs.rmSync(out);
  });

  it('verify のチェックアウトの after_create と merge.verify は、同じサンドボックスの scratch で、資格情報を外した環境で動かす', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    vi.stubEnv('GH_TOKEN', 'owner-token');
    vi.stubEnv('SSH_AUTH_SOCK', '/owner/agent.sock');
    const ex = env.exec({
      workflow:
        '---\nhooks:\n  after_create: "echo install"\nmerge:\n  verify: "true"\n---\n',
    });
    expect(await run(g.gh, undefined, ex.exec)).toBe('done');
    vi.unstubAllEnvs();
    expect(env.sandbox.calls).toHaveLength(2);
    const [install, verify] = env.sandbox.calls as [
      (typeof env.sandbox.calls)[number],
      (typeof env.sandbox.calls)[number],
    ];
    expect(install.args.slice(2)).toEqual(['/bin/sh', '-c', 'echo install']);
    expect(verify.args.slice(2)).toEqual(['/bin/sh', '-c', 'true']);
    for (const call of [install, verify]) {
      expect(call.file).toBe('/usr/bin/sandbox-exec');
      expect(call.env.GH_TOKEN).toBeUndefined();
      expect(call.env.SSH_AUTH_SOCK).toBeUndefined();
      expect(call.env.GIT_TERMINAL_PROMPT).toBe('0');
      expect(
        call.cwd.startsWith(fs.realpathSync(env.home.file('state/verify'))),
      ).toBe(true);
    }
    // インストールの結果（ストア）を verify が使えるよう、同じ scratch を使う
    expect(install.env.TMPDIR).toBe(verify.env.TMPDIR);
    expect(install.env.pnpm_config_store_dir).toBe(
      verify.env.pnpm_config_store_dir,
    );
  });

  it('verify のチェックアウトの after_create が失敗したら、verify は動かさず、どちらが失敗したかを残す', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    env.sandbox.spawn = async (_f, a) => {
      if (a[2] === '/usr/bin/true') return '';
      throw new Error('exit 3');
    };
    const ex = env.exec({
      workflow:
        '---\nhooks:\n  after_create: "true"\nmerge:\n  verify: "true"\n---\n',
    });
    expect(await run(g.gh, undefined, ex.exec)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(lastBody(g)).toContain('after_create が失敗しました');
  });

  it('サンドボックスを使えないときは、verify を外で動かさずに失敗させる（マージしない）', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    const ran: string[] = [];
    env.sandbox.spawn = async (_f, a) => {
      ran.push(a.slice(2).join(' '));
      throw Object.assign(new Error('spawn /usr/bin/sandbox-exec ENOENT'), {
        code: 'ENOENT',
      });
    };
    const ex = env.exec({
      workflow: '---\nmerge:\n  verify: "true"\n---\n',
    });
    expect(await run(g.gh, undefined, ex.exec)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(ran).toEqual(['/usr/bin/true']);
    expect(lastBody(g)).toContain('サンドボックス');
  });

  it('verify が（サンドボックス不可ではない）ふつうのエラーで失敗したときも、マージしない', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    env.sandbox.spawn = async (_f, a) => {
      if (a[2] === '/usr/bin/true') return '';
      throw new Error('テストが失敗しました');
    };
    const ex = env.exec({
      workflow: '---\nmerge:\n  verify: "true"\n---\n',
    });
    expect(await run(g.gh, undefined, ex.exec)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
  });

  it('確認が失敗しても、別の場所は片付ける', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    const ex = env.exec({
      workflow: '---\nmerge:\n  verify: "exit 1"\n---\n',
    });
    expect(await run(g.gh, undefined, ex.exec)).toBe('escalated');
    const dir = ex.calls
      .find((c) => c.startsWith('git worktree add --detach '))
      ?.split(' ')[4] as string;
    expect(ex.calls).toContain(`git worktree remove --force ${dir}`);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('after_create の準備コマンドも、その場所で動かす（依存を入れ直すため）', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    const flag = path.join(os.tmpdir(), `prep-${Date.now()}`);
    const ex = env.exec({
      workflow: `---\nhooks:\n  after_create: "touch ${flag}"\nmerge:\n  verify: "test -f ${flag}"\n---\n`,
    });
    // after_create は作業用のコピーを作るときにも動く。確認の場所で動いたことは、確認が通ることで分かる
    fs.rmSync(flag, { force: true });
    await run(g.gh, undefined, ex.exec);
    expect(g.merges).toHaveLength(1);
    fs.rmSync(flag, { force: true });
  });
});

describe('I5: チェックは ready にしたあとに読み、証拠にならないものは数えない', () => {
  it('skipped と neutral だけのときは、ready のあとのチェックが走り出すのを待つ（結果が出るまでマージしない）', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    g.checkRuns.splice(
      0,
      1,
      { status: 'completed', conclusion: 'skipped' },
      { status: 'completed', conclusion: 'neutral' },
    );
    expect(await run(g.gh)).toBe('waiting_ci');
    expect(g.merges).toHaveLength(0);
  });

  it('draft の間は CI が飛ばされる。ready にしたあとの結果を読んで、成功ならマージする', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    g.checkRuns.splice(0, 1, { status: 'completed', conclusion: 'skipped' });
    g.readyHooks.push(() => {
      g.checkRuns.splice(0, 1, { status: 'completed', conclusion: 'success' });
    });
    expect(await run(g.gh)).toBe('done');
    expect(g.merges).toHaveLength(1);
  });

  it('ready にしたあとに設定が読めなくなれば、マージしない', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    g.readyHooks.push(() => {
      fs.writeFileSync(env.home.file('config.yaml'), '[');
    });
    const events: RunEvent[] = [];
    expect(await run(g.gh, undefined, undefined, events)).toBe('failed');
    expect(g.merges).toEqual([]);
    expect(text(events)).toContain('config.yaml');
  });

  it('ready にしたあとに失敗していたら、マージしない', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    g.readyHooks.push(() => {
      g.checkRuns.splice(0, 1, { status: 'completed', conclusion: 'failure' });
    });
    expect(await run(g.gh)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(lastBody(g)).toContain('チェックが失敗している');
  });

  it('ready にしたあとのチェックが実行中なら、この実行ではマージせず、聞かずに待つ。次の実行で続きから', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    g.checkRuns.splice(0, 1, { status: 'completed', conclusion: 'skipped' });
    g.readyHooks.push(() => {
      g.checkRuns.splice(0, 1, { status: 'in_progress', conclusion: null });
    });
    const before = g.comments.length;
    const events: RunEvent[] = [];
    expect(await run(g.gh, undefined, undefined, events)).toBe('waiting_ci');
    expect(g.merges).toHaveLength(0);
    expect(text(events)).toContain('CI の結果を待っています');
    expect(g.comments).toHaveLength(before);
    expect(labels(g)).not.toContain('twin:needs-human');
    expect(labels(g)).toContain('twin:report');

    // まだ実行中なら、また待つ（確認は増えない）
    expect(await run(g.gh)).toBe('waiting_ci');
    expect(g.comments).toHaveLength(before);

    g.checkRuns.splice(0, 1, { status: 'completed', conclusion: 'success' });
    expect(await run(g.gh)).toBe('done');
    expect(g.merges).toHaveLength(1);
  });

  it('従来の commit status が失敗なら failing、未完了なら pending。check-runs が成功でも', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    g.statusesBySha.set(HEAD_SHA, [{ state: 'failure' }]);
    expect(await run(g.gh)).toBe('escalated');
    expect(g.merges).toHaveLength(0);

    const g2 = atLanding();
    g2.openPull();
    g2.statusesBySha.set(HEAD_SHA, [{ state: 'pending' }]);
    expect(await run(g2.gh)).toBe('waiting_ci');
    expect(g2.merges).toHaveLength(0);
  });

  it('check-runs が読めなければ、確かめた扱いにせず失敗にする', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    const gh: typeof g.gh = async (m, p, b) => {
      if (p.includes('/check-runs'))
        throw new Error('403 Resource not accessible');
      return g.gh(m, p, b);
    };
    const ex = env.exec({ workflow: '---\nmerge:\n  verify: "true"\n---\n' });
    expect(await run(gh, undefined, ex.exec)).toBe('failed');
    expect(g.merges).toHaveLength(0);
  });
});

describe('I7: 承認の記録（承認の印だけでは、承認にしない）', () => {
  it('分身の本体が書いたレビューには、記録が残る（0600）', async () => {
    setAutonomy('dark');
    const g = atReviewGate();
    g.openPull();
    const { agent } = scriptedAgent([advance('確かめた'), approve]);
    await run(g.gh, agent);
    const review = g.comments.find((c) => c.body.includes('twin:review '));
    expect(env.home.readJsonl('state/approvals.jsonl')).toEqual([
      {
        ticket: 'me/app#1',
        commentId: review?.id,
        gate: 'review',
        verdict: 'approve',
        head: HEAD_SHA,
        human_review: 'not_needed',
        pr: 7,
      },
    ]);
    expect(
      fs.statSync(env.home.file('state/approvals.jsonl')).mode & 0o777,
    ).toBe(0o600);
  });

  it('記録の無い承認の印（エージェントが偽造したもの）は、人の確認が要るレビューを覆せない。無視したことはログに残る', async () => {
    setAutonomy('dark');
    const g = atLanding(approveNeedsHuman);
    g.openPull();
    g.reply(reviewComment('review', approve, 2, HEAD_SHA));
    const events: RunEvent[] = [];
    expect(await run(g.gh, undefined, undefined, events)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(text(events)).toContain('記録に無い承認の印を無視しました');
  });

  it('記録のファイルが無ければ（別の端末、状態の消去）、承認を信じず、マージせずに聞く', async () => {
    setAutonomy('dark');
    const g = atLanding(approve, HEAD_SHA, false);
    g.openPull();
    expect(await run(g.gh)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(lastBody(g)).toContain('reason=merge_head');
  });

  it('記録と印が食い違う（印を書き換えた）なら、承認にしない', async () => {
    setAutonomy('dark');
    const g = atLanding(approve, HEAD_SHA, false);
    env.record(g.comments.length - 1, { human_review: 'needed' });
    g.openPull();
    expect(await run(g.gh)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
  });

  it('別のチケットの記録は使わない', async () => {
    setAutonomy('dark');
    const g = atLanding(approve, HEAD_SHA, false);
    env.record(g.comments.length - 1, { ticket: 'me/app#2' });
    g.openPull();
    expect(await run(g.gh)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
  });
});

describe('承認は、承認したときの PR の番号にだけ使える', () => {
  it('閉じた PR（#6）の承認は、同じコミットの別の PR（#7）には移らない。マージせずに聞く', async () => {
    setAutonomy('dark');
    const g = atLanding(approve, HEAD_SHA, false);
    env.record(g.comments.length - 1, { pr: 6 });
    g.openPull({ number: 7 });
    expect(await run(g.gh)).toBe('escalated');
    expect(g.merges).toHaveLength(0);
    expect(lastBody(g)).toContain('reason=merge_head');
  });

  it('PR の番号に結びついていない承認の記録は、assist 以外では使わない（承認のときに PR はある）。assist では使う（PR は承認のあとに出す）', async () => {
    for (const [autonomy, reason] of [
      ['dark', 'merge_head'],
      ['assist', 'merge'],
    ] as const) {
      setAutonomy(autonomy);
      const g = atLanding(approve, HEAD_SHA, false);
      env.record(g.comments.length - 1, { pr: undefined });
      g.openPull({ number: 7 });
      expect(await run(g.gh)).toBe('escalated');
      expect(g.merges).toHaveLength(0);
      expect(lastBody(g)).toContain(`reason=${reason}`);
    }
  });

  it('同じ番号の PR なら、承認として使える', async () => {
    setAutonomy('dark');
    const g = atLanding(approve, HEAD_SHA, false);
    env.record(g.comments.length - 1, { pr: 7 });
    g.openPull({ number: 7 });
    expect(await run(g.gh)).toBe('done');
    expect(g.merges).toHaveLength(1);
  });

  it('マージ済みの PR の印の書き直しも、別の番号の承認では、分身のマージと認めない', async () => {
    setAutonomy('dark');
    const g = atLanding(approve, HEAD_SHA, false);
    env.record(g.comments.length - 1, { pr: 6 });
    g.openPull({ number: 7, merged: true, state: 'closed', draft: false });
    g.issue.state = 'closed';
    await run(g.gh);
    expect(
      g.comments.filter((c) => c.body.includes('twin:merged')),
    ).toHaveLength(0);
  });
});

describe('マージの記録に引用するレビュアーの理由は、無害化して書く', () => {
  it('印から読み戻した理由の @、画像、HTML、閉じる語は、そのままは書かない', async () => {
    setAutonomy('dark');
    const hostile = {
      ...approve,
      human_review_reason:
        '理由 @octocat ![x](https://evil.example/a.png) <img src=x> closes octocat/Hello-World#1',
    };
    const g = atLanding(hostile);
    g.openPull();
    expect(await run(g.gh)).toBe('done');
    const merged = g.comments.find((c) => c.body.includes('twin:merged'))!.body;
    expect(merged).toContain('＠octocat');
    for (const bad of ['@octocat', '![x]', '<img', 'evil.example/a.png'])
      expect(merged).not.toContain(bad);
    expect(merged).not.toMatch(/closes\s+octocat/i);
  });
});

describe('M1: マージのあとで落ちても、次の実行で記録を直す', () => {
  const mergedAndClosed = () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull({ merged: true, state: 'closed', draft: false });
    g.issue.state = 'closed';
    return g;
  };

  it('Issue が閉じ、PR がマージ済みで、マージの印が無ければ、印を書き、done にし、作業用のコピーを片付ける', async () => {
    const g = mergedAndClosed();
    const ex = env.exec();
    expect(await run(g.gh, undefined, ex.exec)).toBe('done');
    expect(
      g.comments.filter((c) => c.body.includes('twin:merged pr=7')),
    ).toHaveLength(1);
    expect(labels(g)).toContain('twin:done');
    expect(ex.calls).toContain('hop rm twin/app-1');
  });

  it('もう一度動かしても、印は増えない（べき等）', async () => {
    const g = mergedAndClosed();
    await run(g.gh);
    const n = g.comments.length;
    const ex = env.exec();
    expect(await run(g.gh, undefined, ex.exec)).toBe('done');
    expect(g.comments).toHaveLength(n);
    expect(ex.calls).not.toContain('hop rm twin/app-1');
  });

  it('Issue が開いたままでも、PR がマージ済みなら同じ', async () => {
    const g = mergedAndClosed();
    g.issue.state = 'open';
    expect(await run(g.gh)).toBe('done');
    expect(
      g.comments.filter((c) => c.body.includes('twin:merged pr=7')),
    ).toHaveLength(1);
    expect(labels(g)).toContain('twin:done');
  });

  it('マージの印が既にあれば、何も書かない', async () => {
    const g = mergedAndClosed();
    g.reply(`<!-- twin:merged pr=7 sha=${HEAD_SHA} -->\nmerged`);
    const n = g.comments.length;
    await run(g.gh);
    expect(g.comments).toHaveLength(n);
  });

  it('PR が無い（調査など）閉じた Issue は、これまでどおり done を返すだけ', async () => {
    setAutonomy('dark');
    const g = env.gitHub();
    g.issue.state = 'closed';
    expect(await run(g.gh)).toBe('done');
    expect(g.comments).toHaveLength(0);
  });
});
