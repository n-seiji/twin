import { describe, expect, it } from 'vitest';
import { DEFAULT_ROUTES } from '../src/core/domain';
import { readRepoRoutes } from '../src/core/chat-routes';
import type { Tracker } from '../src/core/tracker';
import { ALL_ESCALATIONS } from '../src/core/guard';

const SHA = 'a'.repeat(40);

const trackerOf = (files: Record<string, string | Error | undefined>) =>
  ({
    getBranchSha: async () => SHA,
    getFile: async (repo: string) => {
      const f = files[repo];
      if (f instanceof Error) throw f;
      return f;
    },
  }) as Pick<Tracker, 'getBranchSha' | 'getFile'>;

describe('readRepoRoutes（手順の画面が読むもの）', () => {
  it('WORKFLOW.md が無い repo は、既定の手順と、すべての種類を聞く設定', async () => {
    const [r] = await readRepoRoutes(trackerOf({}), ['me/app'], 'main');
    expect(r?.escalationAlways).toEqual(ALL_ESCALATIONS);
    expect(r?.ignoredRoutes).toBeUndefined();
  });

  it('escalation.always を外した repo は、外した種類を返さない（実行が読むのと同じ値）', async () => {
    const [r] = await readRepoRoutes(
      trackerOf({
        'me/app':
          '---\nescalation:\n  always: [open_pr, merge_to_base, payment]\n---\n',
      }),
      ['me/app'],
      'main',
    );
    expect(r?.escalationAlways).toEqual([
      'open_pr',
      'merge_to_base',
      'payment',
    ]);
  });

  it('決まりを守らない手順の上書きは、無視したことと理由を返す', async () => {
    const [r] = await readRepoRoutes(
      trackerOf({
        'me/app': '---\nroutes:\n  docs: [implementation, report]\n---\n',
      }),
      ['me/app'],
      'main',
    );
    expect(r?.routes?.docs).toEqual(DEFAULT_ROUTES.docs);
    expect(r?.ignoredRoutes).toEqual([
      { kind: 'docs', reason: expect.stringContaining('review') },
    ]);
  });

  it('読めない repo は error だけで、ほかの repo は読む', async () => {
    const out = await readRepoRoutes(
      trackerOf({ 'me/a': new Error('HTTP 500'), 'me/b': undefined }),
      ['me/a', 'me/b'],
      'main',
    );
    expect(out[0]).toMatchObject({ repo: 'me/a', error: 'HTTP 500' });
    expect(out[0]?.escalationAlways).toBeUndefined();
    expect(out[1]?.routes).toBeDefined();
  });
});
