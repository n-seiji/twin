import { describe, expect, it } from 'vitest';
import { retryTransient, type GhApi } from '../src/core/tracker';

const failing = (errors: string[]): { gh: GhApi; calls: () => number } => {
  let n = 0;
  return {
    gh: async () => {
      const message = errors[n++];
      if (message) throw new Error(message);
      return { ok: true };
    },
    calls: () => n,
  };
};

describe('retryTransient', () => {
  it('つながらなかっただけの失敗はやり直す', async () => {
    const f = failing([
      'gh api POST x: Post "https://api.github.com/x": dial tcp 20.27.177.116:443: i/o timeout',
    ]);
    await expect(
      retryTransient(f.gh, [0, 0])('POST', 'x', {}),
    ).resolves.toEqual({ ok: true });
    expect(f.calls()).toBe(2);
  });

  it('GitHub が断った失敗はやり直さない（同じコメントを二重に書かない）', async () => {
    const f = failing(['gh api POST x: HTTP 422: Validation Failed']);
    await expect(retryTransient(f.gh, [0, 0])('POST', 'x', {})).rejects.toThrow(
      '422',
    );
    expect(f.calls()).toBe(1);
  });

  it('やり直しても続けば、最後の失敗を返す', async () => {
    const f = failing([
      'dial tcp: i/o timeout',
      'dial tcp: i/o timeout',
      'dial tcp: i/o timeout',
    ]);
    await expect(retryTransient(f.gh, [0, 0])('GET', 'x')).rejects.toThrow(
      'i/o timeout',
    );
    expect(f.calls()).toBe(3);
  });
});
