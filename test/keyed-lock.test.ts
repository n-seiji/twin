import { describe, expect, it } from 'vitest';
import { KeyedLock } from '../src/core/keyed-lock';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

describe('KeyedLock', () => {
  it('同じ鍵は順に 1 つずつ動かし、別の鍵は重ねて動かす', async () => {
    const lock = new KeyedLock();
    const log: string[] = [];
    const gate = deferred();
    const a1 = lock.run('a', async () => {
      log.push('a1 start');
      await gate.promise;
      log.push('a1 end');
    });
    const a2 = lock.run('a', async () => {
      log.push('a2 start');
    });
    const b = lock.run('b', async () => {
      log.push('b');
    });
    await b;
    expect(log).toEqual(['a1 start', 'b']);
    gate.resolve();
    await Promise.all([a1, a2]);
    expect(log).toEqual(['a1 start', 'b', 'a1 end', 'a2 start']);
  });

  it('fn が失敗しても、後ろの待ちは動く（失敗は呼んだ側にだけ返る）', async () => {
    const lock = new KeyedLock();
    const failing = lock.run('a', async () => {
      throw new Error('boom');
    });
    const next = lock.run('a', async () => 'ok');
    await expect(failing).rejects.toThrow('boom');
    await expect(next).resolves.toBe('ok');
  });

  it('待っている間に signal が中止されても、前の保持者が終わるまで後ろは動かず、終わったら動く', async () => {
    const lock = new KeyedLock();
    const gate = deferred();
    const holder = lock.run('a', () => gate.promise);
    const abort = new AbortController();
    let ran = false;
    const waiter = lock.run(
      'a',
      async () => {
        ran = true;
      },
      abort.signal,
    );
    let behindStarted = false;
    const behind = lock.run('a', async () => {
      behindStarted = true;
      return 'behind';
    });
    abort.abort();
    await expect(waiter).rejects.toThrow();
    // 中止の処理が回りきるまで待っても、保持者が持っている間は後ろは始まらない
    await new Promise((r) => setTimeout(r, 10));
    expect(behindStarted).toBe(false);
    gate.resolve();
    await holder;
    await expect(behind).resolves.toBe('behind');
    expect(behindStarted).toBe(true);
    expect(ran).toBe(false);
  });

  it('始める前から中止されていれば、fn を動かさずに断る', async () => {
    const lock = new KeyedLock();
    const abort = new AbortController();
    abort.abort();
    let ran = false;
    await expect(
      lock.run(
        'a',
        async () => {
          ran = true;
        },
        abort.signal,
      ),
    ).rejects.toThrow();
    expect(ran).toBe(false);
  });

  it('動き出した fn は、あとから signal が中止されても止めない（止めるのは fn 自身の仕事）', async () => {
    const lock = new KeyedLock();
    const abort = new AbortController();
    const started = deferred();
    const gate = deferred();
    const running = lock.run(
      'a',
      async () => {
        started.resolve();
        await gate.promise;
        return 'done';
      },
      abort.signal,
    );
    await started.promise;
    abort.abort();
    gate.resolve();
    await expect(running).resolves.toBe('done');
  });
});
