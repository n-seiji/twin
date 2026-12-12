/** 待っている間に中止された。呼ぶ側は「中止」として扱う（失敗にしない） */
export class LockAbortedError extends Error {
  constructor() {
    super('ロックを待っている間に中止されました');
    this.name = 'LockAbortedError';
  }
}

/**
 * 鍵ごとに 1 つずつ順に動かす（同じ repo の共有クローンへの git 操作や、マージを重ねないため）。
 * 待っている間に signal が中止されたら、fn を動かさずに断る。後ろの待ちは、前が終わった時点で動く。
 * 動き出した fn は止めない（止めるのは fn 自身が signal を見て行う）
 */
export class KeyedLock {
  private readonly tails = new Map<string, Promise<unknown>>();

  async run<T>(
    key: string,
    fn: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) throw new LockAbortedError();
    const prev = this.tails.get(key) ?? Promise.resolve();
    const turn = prev.then(
      () => undefined,
      () => undefined,
    );
    const result = (async () => {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => reject(new LockAbortedError());
        signal?.addEventListener('abort', onAbort, { once: true });
        void turn.then(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        });
      });
      return fn();
    })();
    // 待ちの途中で中止された呼び出しは result がすぐ失敗するが、前の保持者はまだ動いている。
    // 後ろに渡す合図は、前の保持者が終わる（turn）のも待つ。result だけ見ると、後ろが保持者と重なって動く
    const tail = Promise.all([
      turn,
      result.then(
        () => undefined,
        () => undefined,
      ),
    ]).then(() => undefined);
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }
}
