import { describe, expect, it } from 'vitest';
import { DEFAULT_ROUTES } from '../src/core/domain';
import { readRepoRoutes } from '../src/core/chat-routes';
import { Tracker } from '../src/core/tracker';
import { ALL_ESCALATIONS } from '../src/core/guard';

const trackerOf = (files: Record<string, string | Error | undefined>) => ({
  getBranchSha: async () => 'abc',
  getFile: async (repo: string) => {
    const f = files[repo];
    if (f instanceof Error) throw f;
    return f;
  },
});

describe('readRepoRoutes（手順の画面が読むもの）', () => {
  it('手順をブランチ名で読めれば、並行で始めた先頭の取得を待たない。あとから失敗しても結果は変わらない', async () => {
    const reads: string[] = [];
    const head = Promise.withResolvers<string>();
    const tracker = new Tracker(async (_, path) => {
      reads.push(path);
      if (path.includes('/branches/'))
        return { commit: { sha: await head.promise } };
      return {
        type: 'file',
        encoding: 'base64',
        content: Buffer.from(
          '---\nroutes:\n  bug: [problem, report]\n---\n',
        ).toString('base64'),
      };
    });
    const [r] = await readRepoRoutes(tracker, ['me/app'], 'release/a+b');
    expect(reads.sort()).toEqual([
      'repos/me/app/branches/release/a+b',
      'repos/me/app/contents/WORKFLOW.md?ref=refs/heads/release/a%2Bb',
    ]);
    head.reject(new Error('HTTP 500'));
    expect(r?.routes?.bug).toEqual(['problem', 'report', 'done']);
  });

  it.each([
    ['repo が無い', 'gh: Not Found (HTTP 404)'],
    ['権限が無い', 'gh: Forbidden (HTTP 403)'],
    ['ブランチが無い', 'gh: Branch not found (HTTP 404)'],
  ])('%sときはブランチを読めなかった理由を返す', async (_, message) => {
    const tracker = new Tracker(async (_, path) => {
      if (path.includes('/branches/')) throw new Error(message);
      throw new Error('gh: Not Found (HTTP 404)');
    });
    expect(await readRepoRoutes(tracker, ['me/app'], 'main')).toEqual([
      { repo: 'me/app', error: message },
    ]);
  });

  it.each([undefined, new Error('No commit found for the ref old (HTTP 404)')])(
    '改名したブランチは転送先の先頭で読み直す（旧名の応答 %s）',
    async (failure) => {
      const tracker = {
        getBranchSha: async () => 'abc',
        getFile: async (_repo: string, _file: string, ref: string) => {
          if (ref === 'abc')
            return '---\nroutes:\n  bug: [problem, report]\n---\n';
          if (failure) throw failure;
          return undefined;
        },
      };
      const [r] = await readRepoRoutes(tracker, ['me/app'], 'old');
      expect(r?.routes?.bug).toEqual(['problem', 'report', 'done']);
    },
  );

  it('WORKFLOW.md が無い repo は、既定の手順と、すべての種類を聞く設定', async () => {
    const refs: string[] = [];
    const [r] = await readRepoRoutes(
      {
        ...trackerOf({}),
        getFile: async (_, _file, ref) => {
          refs.push(ref);
          return undefined;
        },
      },
      ['me/app'],
      'main',
    );
    expect(refs).toEqual(['refs/heads/main', 'abc']);
    expect(r?.routes).toEqual(DEFAULT_ROUTES);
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
