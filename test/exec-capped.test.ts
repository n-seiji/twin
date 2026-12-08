import { describe, expect, it } from 'vitest';
import { execToolCapped } from '../src/core/workspace';

describe('execToolCapped', () => {
  it('上限に達したら子プロセスを止め、最後の途中の行を落として、truncated を返す', async () => {
    const started = Date.now();
    const r = await execToolCapped('sh', ['-c', 'yes abcdefghi'], {
      maxBytes: 1005,
    });
    expect(r.truncated).toBe(true);
    expect(r.stdout.endsWith('\n')).toBe(true);
    expect(r.stdout.length).toBeLessThanOrEqual(1005);
    expect(
      r.stdout.split('\n').every((l) => l === '' || l === 'abcdefghi'),
    ).toBe(true);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('上限に収まれば、そのまま返す', async () => {
    const r = await execToolCapped('printf', ['a\nb\n'], { maxBytes: 100 });
    expect(r).toEqual({ stdout: 'a\nb\n', truncated: false });
  });

  it('時間切れでは子プロセスを止めて、エラーにする', async () => {
    await expect(
      execToolCapped('sleep', ['30'], { maxBytes: 100, timeoutMs: 200 }),
    ).rejects.toThrow('時間切れ');
  });

  it('失敗した終了は、stderr の末尾つきのエラーにする（stderr は上限で切る）', async () => {
    const err = await execToolCapped(
      'sh',
      ['-c', 'yes oops | head -c 300000 >&2; echo FINAL >&2; exit 3'],
      { maxBytes: 100 },
    ).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    const msg = (err as Error).message;
    expect(msg).toContain('FINAL');
    expect(msg.length).toBeLessThan(100_000);
  });

  it('起動できないコマンドはエラーにする', async () => {
    await expect(
      execToolCapped('no-such-command-twin', [], { maxBytes: 100 }),
    ).rejects.toThrow();
  });
});
