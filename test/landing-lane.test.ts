import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentRunOptions } from '../src/core/agent';
import { TwinHome } from '../src/core/home';
import { KeyedLock } from '../src/core/keyed-lock';
import { PROFILE_UPDATE_MARK } from '../src/core/profile-feedback';
import type { GhApi } from '../src/core/tracker';
import {
  advance,
  approve,
  fakeExec,
  scriptedAgent,
  type Script,
} from './helpers';
import { landingEnv } from './landing-env';

const env = landingEnv();

const NEW_HEAD = '3'.repeat(40);
const OK = [{ status: 'completed', conclusion: 'success' }];
const LAND = 'land:me/app';

/** 鍵ごとに、何回取りに来たか（待ちに入ったことを、時間ではなく数で待てる） */
class CountingLock extends KeyedLock {
  readonly counts = new Map<string, number>();
  private readonly waiters: { key: string; n: number; wake: () => void }[] = [];
  reached(key: string, n: number): Promise<void> {
    return new Promise((wake) => {
      if ((this.counts.get(key) ?? 0) >= n) wake();
      else this.waiters.push({ key, n, wake });
    });
  }
  override run<T>(
    key: string,
    fn: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    for (const w of this.waiters)
      if (w.key === key && (this.counts.get(key) ?? 0) >= w.n) w.wake();
    return super.run(key, fn, signal);
  }
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}
const settle = () => new Promise((r) => setTimeout(r, 25));

/** 同じ repo（me/app）の別のチケット。fake は Issue 1 つ分なので、チケットごとに別の GitHub と TWIN_HOME を持ち、鍵だけを共有する */
function ticket(
  name: string,
  o: {
    conflict?: boolean;
    autonomy?: 'dark' | 'supervised';
    order: string[];
    /** この PR がマージされたあとに起きること（ベースが進む） */
    onMerge?: () => void;
  },
) {
  const home = new TwinHome(
    fs.mkdtempSync(path.join(os.tmpdir(), `twin-lane-${name}-`)),
  );
  home.ensure();
  const saved = env.home;
  env.home = home;
  env.setAutonomy(o.autonomy ?? 'dark');
  const g = env.atLanding();
  env.home = saved;
  g.openPull({ mergeable: !o.conflict });
  g.runsBySha.set(NEW_HEAD, OK);
  const ex = fakeExec({ github: g });
  const gh: GhApi = async (method, p, body) => {
    const r = await g.gh(method, p, body);
    if (method === 'PUT' && p.endsWith('/merge')) {
      o.order.push(name);
      o.onMerge?.();
    }
    return r;
  };
  /** 実装役が NEW_HEAD を push してコンフリクトを消す。直し終わるまで、gate で止められる */
  const fixing = (
    gate: Promise<void>,
    started: () => void,
    steps: Script[] = [
      () => {
        g.pulls[0]!.head.sha = NEW_HEAD;
        g.pulls[0]!.mergeable = true;
        ex.state.head = NEW_HEAD;
        return { output: advance('ベースを取り込んだ') };
      },
      advance('テスト OK'),
      approve,
      advance('まとめ'),
    ],
  ) => {
    const { agent } = scriptedAgent(steps);
    let first = true;
    return async (opts: AgentRunOptions) => {
      // profile の更新案の呼び出し（実行の始め）は、実装役の最初の呼び出しではない
      if (opts.noTools && opts.prompt.includes(PROFILE_UPDATE_MARK))
        return agent(opts);
      if (first) {
        first = false;
        started();
        await gate;
      }
      return agent(opts);
    };
  };
  const start = (
    locks: KeyedLock,
    agent?: (
      o: AgentRunOptions,
    ) => ReturnType<typeof scriptedAgent>['agent'] extends (
      ...a: never[]
    ) => infer R
      ? R
      : never,
    signal = new AbortController().signal,
  ) => env.run(gh, agent, ex.exec, [], { locks, home, signal });
  return { g, ex, home, gh, fixing, start };
}

describe('コンフリクトを直しに戻った実行は、終わるまで repo の着地の順番を持つ', () => {
  it('A が実装に戻って直しているあいだ、同じ repo の B の着地は待ち、A の実行が終わってから進む', async () => {
    const order: string[] = [];
    const locks = new CountingLock();
    const a = ticket('A', { conflict: true, order });
    const b = ticket('B', { order });
    const gate = deferred();
    const started = deferred();
    const runA = a.start(locks, a.fixing(gate.promise, started.resolve));
    await started.promise;
    const runB = b.start(locks);
    await locks.reached(LAND, 2);
    await settle();
    // B はまだ何もしていない（マージも、ready も）
    expect(order).toEqual([]);
    expect(b.ex.calls).not.toContain('gh pr ready 7 --repo me/app');
    gate.resolve();
    expect(await runA).toBe('done');
    expect(await runB).toBe('done');
    expect(order).toEqual(['A', 'B']);
  });

  it('A が本人に聞いて終わったら、順番を手放し、B が進む', async () => {
    const order: string[] = [];
    const locks = new CountingLock();
    const a = ticket('A', { conflict: true, order });
    const b = ticket('B', { order });
    const gate = deferred();
    const started = deferred();
    const runA = a.start(
      locks,
      a.fixing(gate.promise, started.resolve, [
        () => {
          a.g.pulls[0]!.head.sha = NEW_HEAD;
          a.g.pulls[0]!.mergeable = true;
          a.ex.state.head = NEW_HEAD;
          return { output: advance('ベースを取り込んだ') };
        },
        advance('テスト OK'),
        { verdict: 'escalate', findings_markdown: '人が見るべき' },
      ]),
    );
    await started.promise;
    const runB = b.start(locks);
    await locks.reached(LAND, 2);
    gate.resolve();
    expect(await runA).toBe('escalated');
    expect(await runB).toBe('done');
    expect(order).toEqual(['B']);
  });

  it('A の実行が失敗して終わったら、順番を手放し、B が進む', async () => {
    const order: string[] = [];
    const locks = new CountingLock();
    const a = ticket('A', { conflict: true, order });
    const b = ticket('B', { order });
    const gate = deferred();
    const started = deferred();
    const runA = a.start(locks, a.fixing(gate.promise, started.resolve, []));
    await started.promise;
    const runB = b.start(locks);
    await locks.reached(LAND, 2);
    gate.resolve();
    expect(await runA).toBe('failed');
    expect(await runB).toBe('done');
    expect(order).toEqual(['B']);
  });

  it('A が直している最中に中止されたら、順番を手放し、B が進む', async () => {
    const order: string[] = [];
    const locks = new CountingLock();
    const a = ticket('A', { conflict: true, order });
    const b = ticket('B', { order });
    const gate = deferred();
    const started = deferred();
    const abortA = new AbortController();
    const runA = a.start(
      locks,
      a.fixing(gate.promise, started.resolve, []),
      abortA.signal,
    );
    await started.promise;
    const runB = b.start(locks);
    await locks.reached(LAND, 2);
    abortA.abort();
    gate.resolve();
    expect(await runA).toBe('canceled');
    expect(await runB).toBe('done');
    expect(order).toEqual(['B']);
  });

  it('B が順番を待っているあいだに中止されたら、マージせず canceled で終わり、A はそのまま進む', async () => {
    const order: string[] = [];
    const locks = new CountingLock();
    const a = ticket('A', { conflict: true, order });
    const b = ticket('B', { order });
    const gate = deferred();
    const started = deferred();
    const abortB = new AbortController();
    const runA = a.start(locks, a.fixing(gate.promise, started.resolve));
    await started.promise;
    const runB = b.start(locks, undefined, abortB.signal);
    await locks.reached(LAND, 2);
    abortB.abort();
    expect(await runB).toBe('canceled');
    gate.resolve();
    expect(await runA).toBe('done');
    expect(order).toEqual(['A']);
    // 全員が終わったら、鍵は空いている
    await expect(locks.run(LAND, async () => 'free')).resolves.toBe('free');
  });

  it('本人の「直してほしい点」で実装に戻るときは、順番を持たない（B はその間にマージできる）', async () => {
    const order: string[] = [];
    const locks = new CountingLock();
    const a = ticket('A', { autonomy: 'supervised', order });
    const b = ticket('B', { order });
    const saved = env.home;
    env.home = a.home;
    expect(await a.start(locks)).toBe('escalated');
    env.answer(a.g, '2. 直してほしい点を書く\nREADME を直して');
    env.home = saved;
    const gate = deferred();
    const started = deferred();
    const runA = a.start(locks, a.fixing(gate.promise, started.resolve, []));
    await started.promise;
    expect(await b.start(locks)).toBe('done');
    expect(order).toEqual(['B']);
    gate.resolve();
    await runA;
  });
});

describe('順番を待っているあいだに本人が書いたことは、順番が来てから読み直して従う', () => {
  /** B は supervised で、本人がアプリで「マージする」と答え済み */
  async function answeredB(order: string[], locks: KeyedLock) {
    const b = ticket('B', { autonomy: 'supervised', order });
    expect(await b.start(locks)).toBe('escalated');
    const saved = env.home;
    env.home = b.home;
    env.answer(b.g, '1. マージする');
    env.home = saved;
    return b;
  }

  it('B が待っているあいだに、本人が「マージする」を取り消す返答を書いたら、順番が来てもマージしない', async () => {
    const order: string[] = [];
    const locks = new CountingLock();
    const b = await answeredB(order, locks);
    const a = ticket('A', { conflict: true, order });
    const gate = deferred();
    const started = deferred();
    const runA = a.start(locks, a.fixing(gate.promise, started.resolve));
    await started.promise;
    const runB = b.start(locks);
    await locks.reached(LAND, 3);
    // 待っている間に、本人が Issue に書く
    b.g.reply('2. 直してほしい点を書く\nREADME の見出しを直して');
    gate.resolve();
    expect(await runA).toBe('done');
    expect(await runB).not.toBe('done');
    expect(order).toEqual(['A']);
    expect(b.g.merges).toHaveLength(0);
    expect(b.g.comments.map((c) => c.body).join('\n')).not.toContain(
      'twin:merged',
    );
  });

  it('持ち越しで待っているあいだに、本人がほかのことを書いたら、持ち越しは終わり、マージせず聞く', async () => {
    const order: string[] = [];
    const locks = new CountingLock();
    const b = await answeredB(order, locks);
    // B の最初のコンフリクトは自分で直し、直した先頭の CI を待つところで止まる
    b.g.pulls[0]!.mergeable = false;
    b.g.runsBySha.set(NEW_HEAD, [{ status: 'in_progress', conclusion: null }]);
    expect(
      await b.start(
        locks,
        b.fixing(Promise.resolve(), () => undefined),
      ),
    ).toBe('waiting_ci');
    b.g.runsBySha.set(NEW_HEAD, OK);
    const a = ticket('A', { conflict: true, order });
    const gate = deferred();
    const started = deferred();
    const runA = a.start(locks, a.fixing(gate.promise, started.resolve));
    await started.promise;
    const before = locks.counts.get(LAND) ?? 0;
    const runB = b.start(locks);
    await locks.reached(LAND, before + 1);
    b.g.reply('README の見出しも直してほしい');
    gate.resolve();
    expect(await runA).toBe('done');
    expect(await runB).toBe('escalated');
    expect(order).toEqual(['A']);
    expect(b.g.merges).toHaveLength(0);
  });
});

describe('3 つの PR が同じファイルを触っていて、3 つとも「マージする」と答え済みのとき', () => {
  it('順にマージされ、コンフリクトの直しは 2 回（1 つにつき 1 回）で、あとから聞かれない', async () => {
    const order: string[] = [];
    const locks = new CountingLock();
    const saved = env.home;
    const names = ['P1', 'P2', 'P3'];
    const worlds: ReturnType<typeof ticket>[] = [];
    let baseMoves = 0;
    for (const name of names) {
      const t = ticket(name, {
        autonomy: 'supervised',
        order,
        // 1 つマージされるたびに、ほかの PR はコンフリクトになる（ベースが進む）
        onMerge: () => {
          const base = String(++baseMoves).repeat(40);
          for (const other of worlds) {
            if (other.g.pulls[0]!.merged) continue;
            other.g.pulls[0]!.mergeable = false;
            other.g.state.baseSha = base;
            other.ex.state.originBase = base;
          }
        },
      });
      worlds.push(t);
      // 最初の到着では、supervised なので聞く。本人がアプリで「マージする」と答える
      expect(await t.start(locks)).toBe('escalated');
      env.home = t.home;
      env.answer(t.g, '1. マージする');
      env.home = saved;
    }
    const open = Promise.resolve();
    const results = await Promise.all(
      worlds.map((t) =>
        t.start(
          locks,
          t.fixing(open, () => undefined),
        ),
      ),
    );
    expect(results).toEqual(['done', 'done', 'done']);
    expect(order).toHaveLength(3);
    expect(new Set(order).size).toBe(3);
    const text = (t: (typeof worlds)[number]) =>
      t.g.comments.map((c) => c.body).join('\n');
    // 直したのは、最初にマージされたもの以外の 2 つ。1 つにつき 1 回
    const fixes = worlds.map(
      (t) => (text(t).match(/<!-- twin:conflict /g) ?? []).length,
    );
    expect(fixes.reduce((a, b) => a + b, 0)).toBe(2);
    expect(Math.max(...fixes)).toBe(1);
    // 聞いたのは、答え済みの最初の 1 回だけ（直したあとに聞き直していない）
    for (const t of worlds)
      expect(text(t).match(/<!-- twin:escalation /g) ?? []).toHaveLength(1);
  });
});
