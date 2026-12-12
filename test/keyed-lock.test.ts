import { describe, expect, it } from 'vitest';
import { KeyedLock, LockAbortedError } from '../src/core/keyed-lock';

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

  describe('acquire（複数の手順にまたがって鍵を持つ）', () => {
    it('release するまで同じ鍵の後ろは動かず、別の鍵は動く。release は何度呼んでもよい', async () => {
      const lock = new KeyedLock();
      const release = await lock.acquire('a');
      const log: string[] = [];
      const behind = lock.run('a', async () => {
        log.push('behind');
      });
      await lock.run('b', async () => {
        log.push('b');
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(log).toEqual(['b']);
      release();
      release();
      await behind;
      expect(log).toEqual(['b', 'behind']);
    });

    it('前の保持者がいるあいだは待ち、終わったら取れる', async () => {
      const lock = new KeyedLock();
      const gate = deferred();
      const holder = lock.run('a', () => gate.promise);
      let got = false;
      const acquiring = lock.acquire('a').then((release) => {
        got = true;
        return release;
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(got).toBe(false);
      gate.resolve();
      await holder;
      (await acquiring)();
      expect(got).toBe(true);
    });

    it('待っている間に中止されたら LockAbortedError で断り、後ろの待ちは前の保持者が終わってから動く', async () => {
      const lock = new KeyedLock();
      const gate = deferred();
      const holder = lock.run('a', () => gate.promise);
      const abort = new AbortController();
      const waiting = lock.acquire('a', abort.signal);
      let behindStarted = false;
      const behind = lock.run('a', async () => {
        behindStarted = true;
      });
      abort.abort();
      await expect(waiting).rejects.toBeInstanceOf(LockAbortedError);
      await new Promise((r) => setTimeout(r, 10));
      expect(behindStarted).toBe(false);
      gate.resolve();
      await holder;
      await behind;
      expect(behindStarted).toBe(true);
    });

    it('始める前から中止されていれば、取らずに断る', async () => {
      const lock = new KeyedLock();
      const abort = new AbortController();
      abort.abort();
      await expect(lock.acquire('a', abort.signal)).rejects.toBeInstanceOf(
        LockAbortedError,
      );
      await expect(lock.run('a', async () => 'ok')).resolves.toBe('ok');
    });
  });
});
