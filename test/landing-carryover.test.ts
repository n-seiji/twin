import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BASE_SHA,
  HEAD_SHA,
  advance,
  approve,
  approveNeedsHuman,
  headAt,
  scriptedAgent,
  type Script,
} from './helpers';
import { recordStopped } from '../src/core/ticket-answered';
import type { RunEvent } from '../src/shared/types';
import { labelsOf as labels, landingEnv, lastBody } from './landing-env';

const env = landingEnv();
const { setAutonomy, run, atLanding } = env;

const NEW_HEAD = '3'.repeat(40);
const NEWER_HEAD = '4'.repeat(40);
const EXTRA_HEAD = '5'.repeat(40);
const OTHER_BASE = '7'.repeat(40);
const OK = [{ status: 'completed', conclusion: 'success' }];
type G = ReturnType<typeof atLanding>;
type World = { g: G; ex: ReturnType<typeof env.exec> };
const escalations = (g: G) =>
  g.comments.filter((c) => c.body.startsWith('<!-- twin:escalation'));
const markers = (g: G, kind: string) =>
  g.comments.filter((c) => c.body.startsWith(`<!-- twin:${kind}`));

/**
 * 本人の答えと、PR のコンフリクトがある世界。
 * answer: 'app' は本人がアプリで「マージする」と答えたあと、'github' は GitHub に直接書いたあと、'none' は答えていない最初の到着
 */
async function world(
  o: {
    autonomy?: 'supervised' | 'assist' | 'dark';
    workflow?: string;
    answer?: 'app' | 'github' | 'none';
  } = {},
): Promise<World> {
  setAutonomy(o.autonomy ?? 'supervised');
  const g = atLanding();
  g.openPull();
  for (const sha of [NEW_HEAD, NEWER_HEAD]) g.runsBySha.set(sha, OK);
  const ex = env.exec(o.workflow ? { workflow: o.workflow } : {});
  if (o.answer !== 'none') {
    expect(await run(g.gh, undefined, ex.exec)).toBe('escalated');
    if (o.answer === 'github') g.reply('1. マージする');
    else env.answer(g, '1. マージする');
  }
  g.pulls[0]!.mergeable = false;
  return { g, ex };
}

/** 実装役がベースを取り込んで head を push し、コンフリクトを消す。作業用のコピーの先頭も同じになる */
const pushes =
  (w: World, head = NEW_HEAD, during?: () => void): Script =>
  () => {
    during?.();
    w.g.pulls[0]!.head.sha = head;
    w.g.pulls[0]!.mergeable = true;
    w.ex.state.head = head;
    return { output: advance('ベースを取り込んだ') };
  };

/** 直す実装、レビューのステージ、レビュアー、結果共有 */
const fixSteps = (
  w: World,
  o: { head?: string; review?: Script; during?: () => void } = {},
): Script[] => [
  pushes(w, o.head, o.during),
  advance('テスト OK'),
  o.review ?? approve,
  advance('まとめ'),
];

async function play(
  w: World,
  steps: Script[] = fixSteps(w),
  extra: Parameters<typeof run>[4] = {},
) {
  const { agent, calls } = scriptedAgent(steps);
  const events: RunEvent[] = [];
  return {
    result: await run(w.g.gh, agent, w.ex.exec, events, extra),
    calls,
    events,
  };
}
const said = (events: RunEvent[], text: string) =>
  events.some((e) => e.text.includes(text));

describe('「マージする」と答えたあとに、分身がコンフリクトを直したとき', () => {
  it('レビュアーが新しい先頭を承認し（人は不要）、大きさも確認も基準内なら、もう一度は聞かずにマージする', async () => {
    const w = await world();
    const { result } = await play(w);
    expect(result).toBe('done');
    expect(w.g.merges).toEqual([
      { number: 7, body: { merge_method: 'squash', sha: NEW_HEAD } },
    ]);
    // 聞いたのは、最初の 1 回だけ
    expect(escalations(w.g)).toHaveLength(1);
    expect(lastBody(w.g)).toContain('twin:merged');
    expect(lastBody(w.g)).toContain('先に「マージする」と答え');
    expect(lastBody(w.g)).toContain('コンフリクトを解消');
    expect(labels(w.g)).toContain('twin:done');
    // あとから、承認のあとに何が変わったかを本人が辿れる（承認した先頭と、その差分へのリンク）
    expect(lastBody(w.g)).toContain(
      `あなたが承認した先頭: ${HEAD_SHA.slice(0, 7)}`,
    );
    expect(lastBody(w.g)).toContain(
      `https://github.com/me/app/compare/${HEAD_SHA}...${NEW_HEAD}`,
    );
  });

  it('マージの前の確認（merge.verify）も動かす。通ればマージする', async () => {
    const w = await world({ workflow: '---\nmerge:\n  verify: "true"\n---\n' });
    expect((await play(w)).result).toBe('done');
    expect(w.g.merges).toHaveLength(1);
  });

  it('確認コマンドが失敗したら、マージせず、これまで通りの理由（マージ前の確認が失敗した）で聞く', async () => {
    const w = await world({
      workflow: '---\nmerge:\n  verify: "false"\n---\n',
    });
    expect((await play(w)).result).toBe('escalated');
    expect(w.g.merges).toHaveLength(0);
    expect(lastBody(w.g)).toContain('reason=merge_blocked');
    expect(lastBody(w.g)).toContain('マージ前の確認が失敗した');
  });

  it('レビュアーが人の確認を求めたら、聞く。先に「マージする」と答えたあと、コンフリクトを直したと伝える', async () => {
    const w = await world();
    const { result } = await play(
      w,
      fixSteps(w, { review: approveNeedsHuman }),
    );
    expect(result).toBe('escalated');
    expect(w.g.merges).toHaveLength(0);
    expect(lastBody(w.g)).toContain('reason=merge');
    expect(lastBody(w.g)).toContain(`head=${NEW_HEAD}`);
    expect(lastBody(w.g)).toContain('先に「マージする」と答え');
    expect(lastBody(w.g)).toContain('コンフリクトを解消');
    expect(lastBody(w.g)).toContain('権限のチェックが変わる');
  });

  it('変更の大きさが上限を超えたら、聞く', async () => {
    const w = await world();
    const { result } = await play(
      w,
      fixSteps(w, {
        during: () => {
          w.g.pulls[0]!.additions = 900;
        },
      }),
    );
    expect(result).toBe('escalated');
    expect(w.g.merges).toHaveLength(0);
    expect(lastBody(w.g)).toContain('上限');
    expect(lastBody(w.g)).toContain('先に「マージする」と答え');
  });

  it('直している間に本人がほかのことを書いたら、持ち越さず聞く（先の答えには触れない）', async () => {
    const w = await world();
    const { result } = await play(
      w,
      fixSteps(w, { during: () => w.g.reply('README の見出しも直してほしい') }),
    );
    expect(result).toBe('escalated');
    expect(w.g.merges).toHaveLength(0);
    expect(lastBody(w.g)).toContain('reason=merge');
    expect(lastBody(w.g)).not.toContain('先に「マージする」と答え');
  });

  it('レビューのあとに、ほかのコミットが PR に積まれたら、承認していない先頭なので聞く（merge_head）', async () => {
    const w = await world();
    const { result } = await play(
      w,
      fixSteps(w, {
        review: () => {
          w.g.pulls[0]!.head.sha = EXTRA_HEAD;
          return { output: approve };
        },
      }),
    );
    expect(result).toBe('escalated');
    expect(w.g.merges).toHaveLength(0);
    expect(lastBody(w.g)).toContain('reason=merge_head');
  });

  it('直す途中で、作業用のコピーと PR がずれて push し直した（ほかのコミットが入ったかもしれない）なら、聞く', async () => {
    const w = await world();
    const { result } = await play(w, [
      // 実装役の push のあと、誰かが別のコミットを PR に積んだ
      pushes(w, NEW_HEAD, () => undefined),
      () => {
        w.g.pulls[0]!.head.sha = EXTRA_HEAD;
        return { output: advance('テスト OK') };
      },
      // 実装に戻って、PR の先頭を取り込んで push し直した
      pushes(w, NEWER_HEAD),
      advance('テスト OK'),
      approve,
      advance('まとめ'),
    ]);
    expect(result).toBe('escalated');
    expect(w.g.merges).toHaveLength(0);
    expect(lastBody(w.g)).toContain('reason=merge');
    expect(lastBody(w.g)).not.toContain('先に「マージする」と答え');
    expect(
      fs.readFileSync(path.join(env.home.dir, 'state/unpushed.jsonl'), 'utf8'),
    ).toContain('me/app#1');
  });

  it('直している間に PR が作り直されたら（別の番号）、先の答えは別の PR のものなので聞く', async () => {
    const w = await world();
    const { result } = await play(
      w,
      fixSteps(w, {
        during: () => {
          w.g.pulls[0]!.state = 'closed';
          w.g.openPull({
            number: 8,
            head: headAt(NEW_HEAD),
            html_url: 'https://github.com/me/app/pull/8',
          });
        },
      }),
    );
    expect(result).toBe('escalated');
    expect(w.g.merges).toHaveLength(0);
    expect(lastBody(w.g)).toContain('reason=merge');
    expect(lastBody(w.g)).not.toContain('先に「マージする」と答え');
  });

  it('直した先頭の CI がまだ終わっていなければ、いったん止まり、次の実行でも持ち越してマージする', async () => {
    const w = await world();
    w.g.runsBySha.set(NEW_HEAD, [{ status: 'in_progress', conclusion: null }]);
    expect((await play(w)).result).toBe('waiting_ci');
    expect(w.g.merges).toHaveLength(0);
    w.g.runsBySha.set(NEW_HEAD, OK);
    expect((await play(w, [])).result).toBe('done');
    expect(w.g.merges).toHaveLength(1);
    expect(escalations(w.g)).toHaveLength(1);
  });

  it('直したあとにベースがまた進んで 2 回目のコンフリクトを直しても、同じ答えで持ち越す（聞くのは最初の 1 回だけ）', async () => {
    const w = await world();
    const { result } = await play(w, [
      ...fixSteps(w, {
        review: () => {
          // 1 回目の直しがレビューされたあと、別の PR がマージされてベースが進む
          w.g.pulls[0]!.mergeable = false;
          w.g.state.baseSha = OTHER_BASE;
          w.ex.state.originBase = OTHER_BASE;
          return { output: approve };
        },
      }),
      pushes(w, NEWER_HEAD),
      advance('テスト OK'),
      approve,
      advance('まとめ'),
    ]);
    expect(result).toBe('done');
    expect(markers(w.g, 'conflict')).toHaveLength(2);
    expect(escalations(w.g)).toHaveLength(1);
    expect(w.g.merges).toEqual([
      { number: 7, body: { merge_method: 'squash', sha: NEWER_HEAD } },
    ]);
  });
});

describe('持ち越しは、本人が見た先頭と取り込んだベースが、今の先頭の祖先であることを GitHub に確かめる', () => {
  it('ふつうの流れ（先頭が先に進んだだけ）なら、本人が見た先頭とベースを今の先頭と比べて、マージする', async () => {
    const w = await world();
    expect((await play(w)).result).toBe('done');
    expect(w.g.state.compares).toEqual([
      `${HEAD_SHA}...${NEW_HEAD}`,
      `${BASE_SHA}...${NEW_HEAD}`,
    ]);
    expect(w.g.merges).toHaveLength(1);
  });

  it('履歴が差し替えられていたら（本人が見た先頭と今の先頭が diverged）、聞く', async () => {
    const w = await world();
    w.g.state.compare = (base) => (base === HEAD_SHA ? 'diverged' : 'ahead');
    expect((await play(w)).result).toBe('escalated');
    expect(w.g.merges).toHaveLength(0);
    expect(lastBody(w.g)).toContain('reason=merge');
    expect(lastBody(w.g)).not.toContain('先に「マージする」と答え');
  });

  it('取り込んだはずのベースが今の先頭に含まれていなければ、聞く', async () => {
    const w = await world();
    w.g.state.compare = (base) => (base === BASE_SHA ? 'diverged' : 'ahead');
    expect((await play(w)).result).toBe('escalated');
    expect(w.g.merges).toHaveLength(0);
    expect(lastBody(w.g)).not.toContain('先に「マージする」と答え');
  });

  it('比べる呼び出しが失敗したら、使わずに聞く', async () => {
    const w = await world();
    w.g.state.compare = () => {
      throw new Error('gh: HTTP 502');
    };
    expect((await play(w)).result).toBe('escalated');
    expect(w.g.merges).toHaveLength(0);
    expect(lastBody(w.g)).toContain('reason=merge');
  });
});

describe('持ち越さないとき（期限・停止・ほかの手がかり）', () => {
  it('最初のコンフリクトの記録から 72 時間を過ぎたら、聞く', async () => {
    const w = await world();
    let t = Date.now();
    const { result } = await play(
      w,
      fixSteps(w, {
        // コンフリクトの記録のあと、直している間に 73 時間が経つ
        during: () => {
          t += 73 * 60 * 60 * 1000;
        },
      }),
      { now: () => t },
    );
    expect(result).toBe('escalated');
    expect(w.g.merges).toHaveLength(0);
    expect(lastBody(w.g)).toContain('reason=merge');
    expect(lastBody(w.g)).not.toContain('先に「マージする」と答え');
  });

  it('答えたあとに本人が実行を止めていたら、続きでも聞く', async () => {
    const w = await world();
    const { result } = await play(
      w,
      fixSteps(w, {
        during: () => recordStopped(env.home, 'me/app#1'),
      }),
    );
    expect(result).toBe('escalated');
    expect(w.g.merges).toHaveLength(0);
    expect(lastBody(w.g)).not.toContain('先に「マージする」と答え');
  });

  it('コンフリクトの直しが sensitive_paths に触れたら、聞く（人が見る理由）', async () => {
    const w = await world();
    const { result } = await play(
      w,
      fixSteps(w, {
        during: () => {
          w.g.pulls[0]!.files.push({ filename: 'src/core/guard.ts' });
        },
      }),
    );
    expect(result).toBe('escalated');
    expect(w.g.merges).toHaveLength(0);
    expect(lastBody(w.g)).toContain('reason=merge');
    expect(lastBody(w.g)).toContain('src/core/guard.ts');
  });

  it('持ち越しを断ったとき、効いているはずだった場合だけ理由をログに残す（最初の到着では残さない）', async () => {
    const first = await world({ answer: 'none' });
    const a = await play(first);
    expect(a.result).toBe('escalated');
    expect(said(a.events, '持ち越しは使いません')).toBe(false);
    const w = await world();
    w.g.state.compare = (base) => (base === HEAD_SHA ? 'diverged' : 'ahead');
    const b = await play(w);
    expect(b.result).toBe('escalated');
    expect(said(b.events, '持ち越しは使いません')).toBe(true);
    expect(said(b.events, '祖先')).toBe(true);
  });
});

describe('持ち越さないとき', () => {
  it('「マージする」と答える前にコンフリクトを直したなら（最初の到着）、これまで通り聞く', async () => {
    const w = await world({ answer: 'none' });
    const { result } = await play(w);
    expect(result).toBe('escalated');
    expect(w.g.merges).toHaveLength(0);
    expect(lastBody(w.g)).toContain('reason=merge');
    expect(lastBody(w.g)).not.toContain('先に「マージする」と答え');
  });

  it('GitHub に直接書いた「マージする」は答えと読まず、直しにも戻らない', async () => {
    const w = await world({ answer: 'github' });
    const { result, calls } = await play(w, []);
    expect(result).toBe('escalated');
    expect(calls).toHaveLength(0);
    expect(markers(w.g, 'conflict')).toHaveLength(0);
    expect(lastBody(w.g)).toContain('アプリで答え直してください');
  });

  it('assist は、答えたあとにコンフリクトしても自分では直さず、これまで通り聞く', async () => {
    const w = await world({ autonomy: 'assist' });
    const { result, calls } = await play(w, []);
    expect(result).toBe('escalated');
    expect(calls).toHaveLength(0);
    expect(w.g.merges).toHaveLength(0);
    expect(markers(w.g, 'conflict')).toHaveLength(0);
    expect(lastBody(w.g)).toContain('reason=merge_blocked');
  });

  it('dark は、答えとは関係なく、基準だけで決める（これまで通り）', async () => {
    const w = await world({ autonomy: 'dark', answer: 'none' });
    expect((await play(w)).result).toBe('done');
    expect(w.g.merges).toHaveLength(1);
    expect(escalations(w.g)).toHaveLength(0);
  });
});
