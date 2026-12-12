import { describe, expect, it } from 'vitest';
import type { Tracker } from '../src/core/tracker';
import type { Gits } from '../src/core/workspace';
import { checkReviewBase } from '../src/core/workspace-checks';

describe('checkReviewBase の fetch', () => {
  it('共有クローンへの fetch は、git の鍵の中で動かす（別の実行の fetch と重ならない）', async () => {
    let locked = false;
    let fetchedInLock: boolean | undefined;
    let have = 'old';
    const git = {
      ticket: async () => '',
      root: async (args: string[]) => {
        if (args[0] === 'fetch') {
          fetchedInLock = locked;
          have = 'new';
          return '';
        }
        return have;
      },
    } as unknown as Gits;
    const tracker = {
      listPullRequests: async () => ({ pullRequests: [], errors: [] }),
      getBranchSha: async () => 'new',
    } as unknown as Tracker;
    const result = await checkReviewBase({
      tracker,
      git,
      gitLock: async (fn) => {
        locked = true;
        try {
          return await fn();
        } finally {
          locked = false;
        }
      },
      repo: 'me/app',
      branch: 'twin/app-1',
      baseBranch: 'main',
      localHead: 'h',
      log: () => {},
    });
    expect(result).toEqual({ kind: 'ok' });
    expect(fetchedInLock).toBe(true);
  });
});
