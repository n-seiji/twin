import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TwinHome } from '../src/core/home';
import { TwinService } from '../src/core/service';
import { labelDefs } from '../src/core/domain';
import { DEFAULT_KINDS } from '../src/shared/definitions';
import { Tracker } from '../src/core/tracker';
import type { Workspaces } from '../src/core/workspace';
import type { RunState } from '../src/shared/types';

const never = () => new Promise<never>(() => {});

/** answerTicket が触る分だけの Tracker。getTicket に着いたら実行が始まった印 */
function fakeTracker(over: { comment?: () => Promise<unknown> } = {}) {
  const log = { comments: [] as string[], kinds: [] as string[], started: 0 };
  const tracker = {
    viewer: async () => 'me',
    comment: async (_ref: unknown, body: string) => {
      log.comments.push(body);
      return over.comment ? over.comment() : { id: 1 };
    },
    getTicket: async () => {
      log.started++;
      return never();
    },
    getComments: async () => [],
    setSecrets: () => {},
    setKind: async (_t: unknown, kind: string) => {
      log.kinds.push(kind);
      return { kind };
    },
    listPullRequests: async () => ({ pullRequests: [], errors: [] }),
  } as unknown as Tracker;
  return { tracker, log };
}

let states: RunState[];
const make = (
  tracker: Tracker,
  onMergeAsk?: (requestId: string, reason: string) => void,
) => {
  const home = new TwinHome(
    fs.mkdtempSync(path.join(os.tmpdir(), 'twin-svc-')),
  );
  home.ensure();
  home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
  return new TwinService(
    home,
    { onRunEvent: () => {}, onRunState: (s) => states.push(s), onMergeAsk },
    { tracker, workspaces: {} as Workspaces },
  );
};
const auth = { mode: 'subscription' } as const;

beforeEach(() => {
  states = [];
});

describe('TwinService.answerTicket', () => {
  it('空の返答は断り、何も書かない', async () => {
    const { tracker, log } = fakeTracker();
    await expect(
      make(tracker).answerTicket('me/app#1', '  ', auth),
    ).rejects.toThrow('返答');
    expect(log.comments).toEqual([]);
  });

  it('同じチケットが実行中なら、コメントを書く前に断る', async () => {
    const { tracker, log } = fakeTracker();
    const service = make(tracker);
    await service.runTicket('me/app#1', auth);
    await expect(
      service.answerTicket('me/app#1', '2 で', auth),
    ).rejects.toThrow('実行中');
    expect(log.comments).toEqual([]);
  });

  it('コメントの投稿に失敗したら、実行は始めず、実行中の枠も空ける', async () => {
    const { tracker, log } = fakeTracker({
      comment: async () => {
        throw new Error('HTTP 500');
      },
    });
    const service = make(tracker);
    await expect(
      service.answerTicket('me/app#1', '2 で', auth),
    ).rejects.toThrow('500');
    expect(log.started).toBe(0);
    expect((await service.runState()).active).toEqual([]);
    // 枠が空いているので、そのまま再送できる
    await expect(
      service.answerTicket('me/app#1', '2 で', auth),
    ).rejects.toThrow('500');
  });

  it('投稿の待ち中に同じチケットの実行が割り込めない（コメントだけ書かれて実行が断られることがない）', async () => {
    let release!: () => void;
    const { tracker, log } = fakeTracker({
      comment: () => new Promise((r) => (release = () => r({}))),
    });
    const service = make(tracker);
    const answering = service.answerTicket('me/app#1', '2 で', auth);
    await expect(service.runTicket('me/app#1', auth)).rejects.toThrow('実行中');
    release();
    expect((await answering).active).toEqual([
      { ticket: 'me/app#1', phase: 'running' },
    ]);
    expect(log.comments).toEqual(['2 で']);
  });

  it('成功したらコメントを 1 回書き、実行が始まる', async () => {
    const { tracker, log } = fakeTracker();
    const service = make(tracker);
    const state = await service.answerTicket('me/app#1', ' 2 で ', auth);
    expect(log.comments).toEqual(['2 で']);
    const running = [{ ticket: 'me/app#1', phase: 'running' }];
    expect(state.active).toEqual(running);
    expect(states.at(-1)?.active).toEqual(running);
  });
});

describe('TwinService.answerTicket の記録（I-1b）', () => {
  const answered = async (comments: unknown[]) => {
    const { tracker } = fakeTracker({ comment: async () => ({ id: 77 }) });
    const home = new TwinHome(
      fs.mkdtempSync(path.join(os.tmpdir(), 'twin-svc-')),
    );
    home.ensure();
    home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
    home.appendJsonl('state/consultations.jsonl', {
      ticket: 'me/app#1',
      commentId: 55,
      reason: 'merge',
    });
    const service = new TwinService(
      home,
      { onRunEvent: () => {}, onRunState: () => {} },
      {
        tracker: { ...tracker, getComments: async () => comments } as Tracker,
        workspaces: {} as Workspaces,
      },
    );
    await service.answerTicket('me/app#1', '1. マージする', auth);
    return home.readJsonl('state/answers.jsonl');
  };

  it('書いたコメントの id と、答えた確認のコメントの id を state/answers.jsonl に残す', async () => {
    expect(
      await answered([
        {
          id: 55,
          author: 'me',
          byTwin: true,
          body: '',
          marker: { kind: 'escalation', attrs: { reason: 'merge' } },
          createdAt: '2026-12-01T00:00:01Z',
        },
      ]),
    ).toEqual([
      expect.objectContaining({
        ticket: 'me/app#1',
        text: '1. マージする',
        consultationCommentId: 55,
        pendingId: expect.any(String),
      }),
      expect.objectContaining({
        ticket: 'me/app#1',
        commentId: 77,
        consultationCommentId: 55,
        pendingId: expect.any(String),
      }),
    ]);
  });

  it('確認が無い返答も、コメントの id は残す（確認の id は無し）', async () => {
    const [pending, done] = await answered([]);
    expect(pending).not.toHaveProperty('consultationCommentId');
    expect(done).toMatchObject({ ticket: 'me/app#1', commentId: 77 });
  });

  it('途中の記録は、コメントを書く前に残す（書いている途中で落ちても、返答を読めるように）', async () => {
    const seen: unknown[] = [];
    const home = new TwinHome(
      fs.mkdtempSync(path.join(os.tmpdir(), 'twin-svc-')),
    );
    home.ensure();
    home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
    const { tracker } = fakeTracker({
      comment: async () => {
        seen.push(...home.readJsonl('state/answers.jsonl'));
        throw new Error('接続が切れた');
      },
    });
    const service = new TwinService(
      home,
      { onRunEvent: () => {}, onRunState: () => {} },
      { tracker, workspaces: {} as Workspaces },
    );
    await expect(
      service.answerTicket('me/app#1', '1. マージする', auth),
    ).rejects.toThrow('接続');
    expect(seen).toEqual([
      expect.objectContaining({
        pendingId: expect.any(String),
        text: '1. マージする',
      }),
    ]);
  });
});

describe('TwinService.answerTicket は、最新でない確認への答えを断る', () => {
  const comments = [
    {
      id: 55,
      author: 'me',
      byTwin: true,
      body: '',
      marker: { kind: 'escalation', attrs: { reason: 'agent' } },
    },
    {
      id: 60,
      author: 'me',
      byTwin: true,
      body: '',
      marker: { kind: 'escalation', attrs: { reason: 'merge' } },
    },
  ];
  const build = () => {
    const { tracker, log } = fakeTracker();
    return {
      log,
      service: make({
        ...tracker,
        getComments: async () => comments,
      } as Tracker),
    };
  };

  it('画面が見せていた確認が最新でなければ、コメントを書かず、実行もしない', async () => {
    const { service, log } = build();
    await expect(
      service.answerTicket('me/app#1', '1', auth, 55),
    ).rejects.toThrow('新しい確認');
    expect(log.comments).toEqual([]);
    expect((await service.runState()).active).toEqual([]);
  });

  it('最新の確認なら通す', async () => {
    const { service, log } = build();
    await service.answerTicket('me/app#1', '1', auth, 60);
    expect(log.comments).toEqual(['1']);
  });
});

describe('TwinService.getTicket', () => {
  function withAsks(...reasons: string[]) {
    const comments = reasons.map((reason, id) => ({
      id,
      author: 'me',
      body: '',
      marker: { kind: 'escalation', attrs: { reason } },
    }));
    const getComments = vi.fn(async () => comments);
    const tracker = {
      ...fakeTracker().tracker,
      getTicket: async () => ({
        id: 'me/app#1',
        repo: 'me/app',
        needsHuman: true,
      }),
      getFileWithSha: async () => undefined,
      getComments,
    } as unknown as Tracker;
    const onMergeAsk = vi.fn();
    return {
      tracker,
      comments,
      getComments,
      onMergeAsk,
      service: make(tracker, onMergeAsk),
    };
  }

  it.each(['merge', 'merge_head'])(
    'PR の取得中に最新の相談 %s を知らせ、詳細にも同じコメントを使う',
    async (reason) => {
      const { tracker, comments, getComments, onMergeAsk, service } = withAsks(
        'agent',
        reason,
      );
      const pr = Promise.withResolvers<void>();
      const listPullRequests = vi
        .spyOn(tracker, 'listPullRequests')
        .mockImplementation(async () => {
          await pr.promise;
          return { pullRequests: [], errors: ['me/app'] };
        });
      const detail = service.getTicket('me/app#1', 'read-1');
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(onMergeAsk.mock.calls).toEqual([['read-1', reason]]);
      pr.resolve();
      expect(await detail).toMatchObject({
        comments,
        pullRequestErrors: ['me/app'],
      });
      expect(getComments).toHaveBeenCalledTimes(1);
      expect(listPullRequests).toHaveBeenCalledTimes(1);
      expect(listPullRequests).toHaveBeenCalledWith(
        expect.any(Array),
        expect.any(String),
        'display',
      );
      expect(onMergeAsk).toHaveBeenCalledTimes(1);
    },
  );

  it('マージの相談が古いときや、途中の通知を求めていないときは知らせない', async () => {
    const old = withAsks('merge', 'merge_blocked');
    await old.service.getTicket('me/app#1', 'read-2');
    expect(old.onMergeAsk).not.toHaveBeenCalled();
    const plain = withAsks('merge');
    await plain.service.getTicket('me/app#1');
    expect(plain.onMergeAsk).not.toHaveBeenCalled();
  });

  it('途中の通知用の ID が不正なら読み始める前に断る', async () => {
    const { service, getComments } = withAsks('merge');
    for (const id of ['', 'a'.repeat(65), 123 as never]) {
      await expect(service.getTicket('me/app#1', id)).rejects.toThrow('ID');
    }
    expect(getComments).not.toHaveBeenCalled();
  });

  it('設定に無い repo のチケットは読まない', async () => {
    const { tracker } = fakeTracker();
    await expect(make(tracker).getTicket('other/repo#1')).rejects.toThrow(
      '設定の repos にありません',
    );
  });
});

describe('TwinService.setTicketKind', () => {
  it('実行中のチケットの種類は変えられない', async () => {
    const { tracker, log } = fakeTracker();
    const service = make(tracker);
    await service.runTicket('me/app#1', auth);
    await expect(service.setTicketKind('me/app#1', 'bug')).rejects.toThrow(
      '実行中',
    );
    expect(log.kinds).toEqual([]);
  });

  it('知らない種類は断る', async () => {
    const { tracker, log } = fakeTracker();
    await expect(
      make(tracker).setTicketKind('me/app#1', 'nope' as never),
    ).rejects.toThrow('種類');
    expect(log.kinds).toEqual([]);
  });

  it('実行していなければ、取ったチケットの種類のラベルを入れ替える', async () => {
    const { tracker, log } = fakeTracker();
    const service = make({
      ...tracker,
      getTicket: async () => ({ id: 'me/app#1', labels: [] }),
      setKind: tracker.setKind,
    } as unknown as Tracker);
    await service.setTicketKind('me/app#1', 'investigation');
    expect(log.kinds).toEqual(['investigation']);
  });
});

describe('TwinService.setTicketPriority', () => {
  const withTickets = () => {
    const home = new TwinHome(
      fs.mkdtempSync(path.join(os.tmpdir(), 'twin-svc-pri-')),
    );
    home.ensure();
    home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
    const tracker = {
      listTickets: async () => [
        { id: 'me/app#1', repo: 'me/app', kind: 'bug' },
      ],
      getTicket: async () => ({ id: 'me/app#1', repo: 'me/app' }),
      getComments: async () => [],
      listPullRequests: async () => ({ pullRequests: [], errors: [] }),
      viewer: async () => 'me',
      listBranchFiles: async () => [],
    } as unknown as Tracker;
    const service = new TwinService(
      home,
      { onRunEvent: () => {}, onRunState: () => {} },
      { tracker, workspaces: {} as Workspaces },
    );
    return service;
  };

  it('本人の変更を記録して、一覧のチケットに付く', async () => {
    const service = withTickets();
    const set = await service.setTicketPriority('me/app#1', 'urgent', true);
    expect(set).toMatchObject({ urgent: true, important: false, by: 'owner' });
    expect((await service.listTickets())[0]?.priority).toMatchObject({
      urgent: true,
      by: 'owner',
    });
  });

  it('Issue の URL で渡されても、owner/repo#番号の形で記録する', async () => {
    const service = withTickets();
    await service.setTicketPriority('me/app#1', 'urgent', true);
    await service.setTicketPriority(
      'https://github.com/me/app/issues/1',
      'important',
      true,
    );
    expect((await service.listTickets())[0]?.priority).toMatchObject({
      urgent: true,
      important: true,
      by: 'owner',
    });
  });

  it('画面が古くても押していない方の保存値を消さない', async () => {
    const service = withTickets();
    await service.setTicketPriority('me/app#1', 'important', true);
    await service.setTicketPriority('me/app#1', 'urgent', true);
    expect(
      await service.setTicketPriority('me/app#1', 'important', false),
    ).toMatchObject({ urgent: true, important: false });
  });

  it('表示がオフで保存はオンなら、オンにする要求を重ねてもオフにならない', async () => {
    const service = withTickets();
    await service.setTicketPriority('me/app#1', 'urgent', true);
    await service.setTicketPriority('me/app#1', 'important', true);
    expect(
      await service.setTicketPriority('me/app#1', 'urgent', true),
    ).toMatchObject({ urgent: true, important: true });
  });

  it('項目以外の値、真偽値でない指定、設定に無い repo は断る', async () => {
    const service = withTickets();
    for (const invalid of ['other', { urgent: true, important: true }, null]) {
      await expect(
        service.setTicketPriority('me/app#1', invalid as never, true),
      ).rejects.toThrow('急ぎ');
    }
    for (const invalid of ['false', 0, null, undefined]) {
      await expect(
        service.setTicketPriority('me/app#1', 'urgent', invalid as never),
      ).rejects.toThrow('true');
    }
    expect((await service.listTickets())[0]?.priority).toBeUndefined();
    await expect(
      service.setTicketPriority('other/repo#1', 'urgent', true),
    ).rejects.toThrow('設定の repos にありません');
  });
});

describe('TwinService.adoptTicket', () => {
  const adoptWith = (author: string) => {
    const adopted: unknown[] = [];
    const tracker = {
      viewer: async () => 'me',
      getTicket: async () => ({ author }),
      adopt: async (ref: unknown) => {
        adopted.push(ref);
        return { author };
      },
    } as unknown as Tracker;
    return { service: make(tracker), adopted };
  };

  it('本人以外が作った Issue は、ラベルを付けずに断る', async () => {
    const { service, adopted } = adoptWith('stranger');
    await expect(service.adoptTicket('me/app#1')).rejects.toThrow(
      'この Issue は本人以外が作成したものなので、分身は扱いません（本文を後から書き換えられるため）。内容を写した Issue を本人が作り直してください',
    );
    expect(adopted).toHaveLength(0);
  });

  it('本人が作った Issue は引き受ける', async () => {
    const { service, adopted } = adoptWith('me');
    await service.adoptTicket('me/app#1');
    expect(adopted).toHaveLength(1);
  });
});

describe('TwinService.closeTicket / releaseTicket', () => {
  /** 閉じる・やめるが tracker に渡したものを記録する */
  const lifecycleTracker = () => {
    const log = { closed: [] as string[], released: 0 };
    const tracker = {
      ...fakeTracker().tracker,
      getTicket: async () => ({ id: 'me/app#1', labels: [] }),
      closeIssue: async (_t: unknown, reason: string) => {
        log.closed.push(reason);
        return { state: 'closed' };
      },
      release: async () => {
        log.released++;
        return { labels: [] };
      },
    } as unknown as Tracker;
    return { tracker, log };
  };

  it('操作の先頭で Issue の取得を重ねない', async () => {
    const methods: string[] = [];
    const service = make(
      new Tracker(async (method, path) => {
        methods.push(method);
        if (path.includes('/labels?')) return labelDefs(DEFAULT_KINDS);
        return {
          number: 1,
          labels: ['twin'],
          state: method === 'PATCH' ? 'closed' : 'open',
        };
      }),
    );
    await service.setTicketKind('me/app#1', 'bug');
    expect(methods).toEqual(['GET', 'GET', 'PUT']);
    methods.length = 0;
    await service.releaseTicket('me/app#1');
    expect(methods).toEqual(['GET', 'PUT']);
    methods.length = 0;
    await service.closeTicket('me/app#1', 'completed');
    expect(methods).toEqual(['PATCH']);
  });

  it('実行していなければ、理由をつけて閉じる', async () => {
    const { tracker, log } = lifecycleTracker();
    await make(tracker).closeTicket('me/app#1', 'not_planned');
    expect(log.closed).toEqual(['not_planned']);
  });

  it('知らない理由では閉じない', async () => {
    const { tracker, log } = lifecycleTracker();
    await expect(
      make(tracker).closeTicket('me/app#1', 'duplicate' as never),
    ).rejects.toThrow('理由');
    expect(log.closed).toEqual([]);
  });

  it('実行していなければ、任せるのをやめる', async () => {
    const { tracker, log } = lifecycleTracker();
    await make(tracker).releaseTicket('me/app#1');
    expect(log.released).toBe(1);
  });

  it('実行中のチケットは、閉じることも任せるのをやめることもできない', async () => {
    const { tracker, log } = lifecycleTracker();
    // 実行が途中で落ちて枠が空かないよう、実行は最初の読み込みで止まったままにする
    const stuck = { getTicket: never } as unknown as Tracker;
    const service = make({
      ...tracker,
      getTicket: never,
      withKinds: () => stuck,
    } as unknown as Tracker);
    await service.runTicket('me/app#1', auth);
    await expect(service.closeTicket('me/app#1', 'completed')).rejects.toThrow(
      '実行中か順番待ち',
    );
    await expect(service.releaseTicket('me/app#1')).rejects.toThrow(
      '実行中か順番待ち',
    );
    expect(log).toEqual({ closed: [], released: 0 });
  });

  it('設定に無い repo は触らない', async () => {
    const { tracker, log } = lifecycleTracker();
    await expect(
      make(tracker).closeTicket('other/repo#1', 'completed'),
    ).rejects.toThrow('設定の repos にありません');
    await expect(make(tracker).releaseTicket('other/repo#1')).rejects.toThrow(
      '設定の repos にありません',
    );
    expect(log).toEqual({ closed: [], released: 0 });
  });
});
