import { describe, expect, it } from 'vitest';
import { KeyedLock } from '../src/core/keyed-lock';
import { fakeWorkspaces, scriptedAgent } from './helpers';
import { landingEnv } from './landing-env';

const env = landingEnv();
const { setAutonomy, run, atLanding } = env;

/** どの鍵で待ちに入ったかが分かる鍵。待ちに入ったことを、時間ではなく印で待てる */
class WatchedLock extends KeyedLock {
  readonly keys: string[] = [];
  private readonly waiters = new Map<string, () => void>();
  entered(key: string): Promise<void> {
    return new Promise((resolve) => {
      if (this.keys.includes(key)) resolve();
      else this.waiters.set(key, resolve);
    });
  }
  override run<T>(
    key: string,
    fn: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    this.keys.push(key);
    this.waiters.get(key)?.();
    return super.run(key, fn, signal);
  }
}

/** 鍵を握ったまま、外から放すまで他を待たせる */
function hold(locks: KeyedLock, key: string) {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  void locks.run(key, () => held);
  return release;
}

describe('同じ repo の実行どうしの鍵', () => {
  it('ほかのチケットがマージしているあいだは、マージを始めず、終わってから進める', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    const locks = new WatchedLock();
    const release = hold(locks, 'land:me/app');
    const ex = env.exec();
    const running = run(g.gh, undefined, ex.exec, [], { locks });
    await locks.entered('land:me/app');
    // 鍵の外では、マージに向けた操作（ready、マージ）が始まっていない
    expect(ex.calls).not.toContain('gh pr ready 7 --repo me/app');
    expect(g.merges).toHaveLength(0);
    release();
    expect(await running).toBe('done');
    expect(g.merges).toHaveLength(1);
    // 着地の中の共有クローンへの操作は、git の鍵を通る
    expect(locks.keys).toContain('git:me/app');
  });

  it('マージの鍵を待っているあいだに中止されたら、マージせず canceled で終わる', async () => {
    setAutonomy('dark');
    const g = atLanding();
    g.openPull();
    const locks = new WatchedLock();
    hold(locks, 'land:me/app');
    const abort = new AbortController();
    const ex = env.exec();
    const running = run(g.gh, undefined, ex.exec, [], {
      locks,
      signal: abort.signal,
    });
    await locks.entered('land:me/app');
    abort.abort();
    expect(await running).toBe('canceled');
    expect(g.merges).toHaveLength(0);
  });

  it('共有クローンの鍵を待っているあいだに中止されたら、作業用のコピーを作らず canceled で終わる', async () => {
    setAutonomy('dark');
    const g = atLanding();
    let ensured = 0;
    const base = fakeWorkspaces(() => env.workspace);
    const workspaces = Object.assign(Object.create(base), {
      ensure: async () => {
        ensured++;
        return env.workspace;
      },
    });
    const locks = new WatchedLock();
    hold(locks, 'git:me/app');
    const abort = new AbortController();
    const running = run(g.gh, scriptedAgent([]).agent, undefined, [], {
      locks,
      signal: abort.signal,
      workspaces,
    });
    await locks.entered('git:me/app');
    abort.abort();
    expect(await running).toBe('canceled');
    expect(ensured).toBe(0);
  });
});
