import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
    withKinds() {
      return this;
    },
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
    {
      tracker,
      agent: vi.fn(),
      workspaces: {} as Workspaces,
      run: { exec: async () => '' },
    },
  );
};
const auth = { mode: 'subscription' } as const;

beforeEach(() => {
  states = [];
});

describe('config.yaml の保護', () => {
  const setup = () => {
    const home = new TwinHome(
      fs.mkdtempSync(path.join(os.tmpdir(), 'twin-conf-')),
    );
    home.ensure();
    const file = home.file('config.yaml');
    const { tracker, log } = fakeTracker();
    const open = () =>
      new TwinService(
        home,
        { onRunEvent: () => {}, onRunState: () => {} },
        { tracker, run: { exec: async () => '' } },
      );
    return { file, home, open, log, tracker };
  };

  it('起動後に消えても保存や読み直しで再作成しない', async () => {
    const { home, file, open } = setup();
    const service = open();
    const config = home.loadConfig();
    fs.unlinkSync(file);
    expect(() => home.loadConfig()).toThrow('twin を開き直して');
    expect(() => home.loadConfig()).toThrow('ファイルがありません');
    await expect(service.saveConfig(config)).rejects.toThrow(
      'ファイルがありません',
    );
    await expect(service.listTickets(auth)).rejects.toThrow(
      'ファイルがありません',
    );
    expect(fs.existsSync(file)).toBe(false);
    fs.mkdirSync(file);
    expect(() => home.loadConfig()).toThrow(/config.yaml.*EISDIR/);
  });

  it('起動時にファイルを作れなければ、場所と理由が分かり、既定の予算を使わない', () => {
    const { home, file, open } = setup();
    fs.unlinkSync(file);
    fs.symlinkSync(home.file('missing'), file);
    expect(open).not.toThrow();
    expect(() => home.loadConfig()).toThrow('ファイルがありません');
    expect(() => home.loadConfig()).toThrow(file);
  });

  it('リンク先を一度に置き換え、権限を保って保存する。書き込み失敗は元の内容のまま', () => {
    const { home, file } = setup();
    const target = home.file('other.yaml');
    fs.renameSync(file, target);
    fs.chmodSync(target, 0o600);
    fs.symlinkSync('other.yaml', file);
    const ino = fs.statSync(target).ino;
    home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
    expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
    expect(fs.statSync(target).ino).not.toBe(ino);
    expect(fs.statSync(target).mode & 0o777).toBe(0o600);
    expect(home.loadConfig().repos).toEqual(['me/app']);
    const old = fs.readFileSync(target);
    const files = fs.readdirSync(home.dir);
    const sync = vi.spyOn(fs, 'fsyncSync').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    try {
      expect(() =>
        home.saveConfig({ ...home.loadConfig(), repos: [] }),
      ).toThrow();
    } finally {
      sync.mockRestore();
    }
    expect(fs.readFileSync(target)).toEqual(old);
    expect(fs.readdirSync(home.dir)).toEqual(files);
  });

  it.each([
    ['defaults: main', 'defaults'],
    ['defaults: { base_branch: "" }', 'defaults.base_branch'],
    ['defaults: { base_branch: "  " }', 'defaults.base_branch'],
    ['defaults: { base_branch: 2026 }', 'defaults.base_branch'],
    ['defaults: { base_branch: }', 'defaults.base_branch'],
    ['claude: { model: 5 }', 'claude.model'],
    ['agentApp: {appId: [true]}', 'agentApp.appId'],
    ['agentApp: {appId: false}', 'agentApp.appId'],
    ['agentApp: foo', 'agentApp'],
    ['preview: {port_range: [4000, invalid]}', 'port_range'],
    ['preview: {port_range: [.inf, 4500]}', 'port_range'],
    ['repos: [me/app, private-value]', '2 番目'],
    ['value: *private-value', 'YAML に誤りがあります'],
  ])('正しくない %s は場所と項目だけ知らせる', (text, reason) => {
    const { home, file } = setup();
    fs.writeFileSync(file, text);
    expect(() => home.loadConfig()).toThrow(reason);
    expect(() => home.loadConfig()).toThrow(file);
    expect(() => home.loadConfig()).not.toThrow('private-value');
  });

  it.each(['1234567', '12345678901234567890123456789'])(
    '引用符のない App ID %s の桁を保存後も保つ',
    (id) => {
      const { home, file } = setup();
      fs.writeFileSync(
        file,
        'agentApp:\n  appId: ' + id + '\nclaude: {monthly_budget_usd: 0}',
      );
      const c = home.loadConfig();
      expect(c.agentApp?.appId).toBe(id);
      expect(c.claude.monthly_budget_usd).toBe(0);
      home.saveConfig(c);
      expect(home.loadConfig().agentApp?.appId).toBe(id);
    },
  );

  it.each(['claude: {model: null}', 'claude: {model: ""}', 'defaults: {}'])(
    '空のモデルと未指定のベースは引き続き読める（%s）',
    (text) => {
      const { home, file } = setup();
      fs.writeFileSync(file, text);
      const c = home.loadConfig();
      expect(c.claude.model).toBeUndefined();
      expect(c.defaults.base_branch).toBe('main');
    },
  );

  it.each([
    'repos: [\nprivate-value',
    '',
    '# comment',
    'private-value',
    'repos: private-value',
    'claude: {monthly_budget_usd: private-value}',
    'claude: *missing',
  ])(
    '設定が壊れても起動し、読み書き・実行・返答を止める（%#）',
    async (bad) => {
      const { home, file, open, log } = setup();
      const valid = home.loadConfig();
      fs.writeFileSync(file, bad);
      const service = open();
      expect(() => home.loadConfig()).toThrow(
        /config.yaml.*GitHub から読み直す/,
      );
      expect(() => home.loadConfig()).not.toThrow(/private-value/);
      expect(() => home.saveConfig(valid)).toThrow(/config.yaml/);
      await expect(service.saveConfig(valid)).rejects.toThrow('config.yaml');
      await expect(service.overview('cached')).rejects.toThrow('config.yaml');
      await expect(service.listTickets(auth)).rejects.toThrow('config.yaml');
      await expect(service.runTicket('me/app#1', auth)).rejects.toThrow(
        'config.yaml',
      );
      await expect(
        service.answerTicket('me/app#1', 'マージする', auth),
      ).rejects.toThrow('config.yaml');
      expect(fs.readFileSync(file, 'utf8')).toBe(bad);
      expect(log.comments).toEqual([]);
      expect((await service.runState()).active).toEqual([]);
      fs.writeFileSync(
        file,
        'repos: [me/app]\nclaude: {monthly_budget_usd: 0}',
      );
      expect((await service.overview()).config.claude.monthly_budget_usd).toBe(
        0,
      );
    },
  );

  it('返答の照合中に壊れたら、記録と投稿の前に止めて枠を返す', async () => {
    const { home, file, open, log, tracker } = setup();
    home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
    const service = open();
    tracker.getComments = async () => {
      fs.writeFileSync(file, '[');
      return [];
    };
    await expect(service.answerTicket('me/app#1', '1', auth)).rejects.toThrow(
      'config.yaml',
    );
    expect((await service.runState()).active).toEqual([]);
    expect(home.readJsonl('state/answers.jsonl')).toEqual([]);
    expect(log.comments).toEqual([]);
  });

  it('投稿が済んだ時点で壊れていたら、投稿記録は残して実行を失敗で終える', async () => {
    const { home, file, open, tracker } = setup();
    const config = { ...home.loadConfig(), repos: ['me/app'] };
    home.saveConfig(config);
    const service = open();
    tracker.comment = async () => {
      fs.writeFileSync(file, '[');
      return { id: 9 } as Awaited<ReturnType<Tracker['comment']>>;
    };
    await service.answerTicket('me/app#1', '1', auth);
    await vi.waitFor(
      async () =>
        expect(await service.runState()).toEqual({
          active: [],
          last: { 'me/app#1': 'failed' },
        }),
      { timeout: 500 },
    );
    expect(home.readJsonl('state/answers.jsonl').at(-1)).toMatchObject({
      commentId: 9,
    });
    fs.writeFileSync(file, JSON.stringify(config));
    expect((await service.runLog('me/app#1')).at(-1)?.text).toContain(
      'config.yaml',
    );
  });
});

describe('TwinService.overview', () => {
  it('保存は本人確認を始めずに返す', async () => {
    const viewer = vi.fn(async () => ({ login: 'me' }));
    const service = make(new Tracker(viewer));
    const local = await service.overview('cached');
    expect((await service.saveConfig(local.config)).viewerPending).toBe(true);
    expect(viewer).not.toHaveBeenCalled();
  });

  it('本人確認の通信エラーだけ理由を伏せ字で残す', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const service = make(
        new Tracker(async () => {
          throw new Error('timeout sk-ant-1234567890');
        }),
      );
      expect((await service.overview()).viewerError).toBe('unknown');
      const logged = spy.mock.calls.flat().join(' ');
      expect(logged).toContain('timeout');
      expect(logged).not.toContain('sk-ant-');
    } finally {
      spy.mockRestore();
    }
  });
  it('本人の名前は一覧が認証で失敗したときだけ取り直す', async () => {
    let reads = 0;
    let failure = '';
    const tracker = new Tracker(async (_, path) => {
      if (path === 'user') return { login: 'user' + ++reads };
      if (path.includes('/contents/')) throw new Error('HTTP 404');
      if (failure) throw new Error(failure);
      return [];
    });
    const service = make(tracker);
    for (let i = 0; i < 3; i++)
      expect((await service.overview()).viewer).toBe('user1');
    expect(reads).toBe(1);
    failure = 'timeout';
    await expect(service.listTickets()).rejects.toThrow(failure);
    expect((await service.overview()).viewer).toBe('user1');
    failure = 'HTTP 401';
    await expect(service.listTickets()).rejects.toThrow(failure);
    expect(reads).toBe(1);
    expect((await service.overview()).viewer).toBe('user2');
    expect(await tracker.viewer()).toBe('user2');
    expect(reads).toBe(2);
  });

  it('本人確認が止まっていても、一覧用の設定を先に返す', async () => {
    const service = make(new Tracker(never));
    void service.overview();
    expect(await service.overview('cached')).toMatchObject({
      config: { repos: ['me/app'] },
      viewerPending: true,
    });
  }, 500);

  it.each([
    [4, '認証が必要', 'login'],
    [1, 'To get started with GitHub CLI, please run: gh auth login', 'login'],
    [1, 'gh: Bad credentials (HTTP 401)', 'login'],
    [1, 'gh: rate limit exceeded (HTTP 403)', 'unknown'],
    [1, 'connection refused', 'unknown'],
  ] as const)(
    'gh の失敗 %s %s を区別し、回復したら本人の名前を返す',
    async (code, message, viewerError) => {
      let failed = true;
      const service = make(
        new Tracker(async () => {
          if (failed) throw Object.assign(new Error(message), { code });
          return { login: 'me' };
        }),
      );
      const first = await service.overview();
      expect(first.viewerError).toBe(viewerError);
      expect(first.config.repos).toEqual(['me/app']);
      failed = false;
      const second = await service.overview();
      expect(second.viewer).toBe('me');
      expect(second.viewerError).toBeUndefined();
    },
  );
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
    await vi.waitFor(() => expect(log.started).toBe(1));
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
        run: { exec: async () => '' },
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
    const service = make({
      ...tracker,
      getTicket: never,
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
describe('データの用意と保存', () => {
  const create = (home: TwinHome) =>
    new TwinService(
      home,
      { onRunEvent: () => {}, onRunState: () => {} },
      { tracker: fakeTracker().tracker },
    );
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0))
      fs.rmSync(dir, { recursive: true, force: true });
  });
  const temp = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-start-'));
    dirs.push(dir);
    return new TwinHome(dir);
  };
  it('作れないフォルダの場所と対処を伝え、直したら同じ core で読み直せる', async () => {
    const parent = temp(),
      home = new TwinHome(parent.file('data'));
    fs.chmodSync(parent.dir, 0o500);
    try {
      const service = create(home);
      await expect(service.overview('cached')).rejects.toThrow(home.dir);
      await expect(service.overview('cached')).rejects.toThrow(
        /フォルダ.*親フォルダ.*権限.*GitHub から読み直す/,
      );
      fs.chmodSync(parent.dir, 0o700);
      expect((await service.overview('cached')).config.repos).toEqual([]);
      expect(fs.existsSync(home.file('logs'))).toBe(true);
    } finally {
      fs.chmodSync(parent.dir, 0o700);
    }
  });
  it('初回の設定を書いている途中で止まっても半端な設定を残さない', () => {
    const home = temp(),
      file = home.file('config.yaml');
    const write = fs.writeFileSync;
    const stub = vi
      .spyOn(fs, 'writeFileSync')
      .mockImplementationOnce((target) => {
        write(target, '# partial');
        throw Object.assign(
          new Error('ENOSPC: no space left on device, write'),
          { code: 'ENOSPC' },
        );
      });
    try {
      create(home);
    } finally {
      stub.mockRestore();
    }
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.readdirSync(home.dir).some((x) => x.endsWith('.tmp'))).toBe(
      false,
    );
    expect(home.loadConfig().repos).toEqual([]);
  });
  it('書き出し中に別の設定が作られたらそれを使う', () => {
    const home = temp(),
      file = home.file('config.yaml');
    const sync = vi
      .spyOn(fs, 'fsyncSync')
      .mockImplementationOnce(() =>
        fs.writeFileSync(file, 'repos: [demo/other]'),
      );
    try {
      create(home);
    } finally {
      sync.mockRestore();
    }
    expect(home.loadConfig().repos).toEqual(['demo/other']);
  });
  it.each([
    ['EACCES', '権限'],
    ['ENOSPC', '空き容量'],
    ['EROFS', '読み取り専用'],
    ['EPERM', 'ロック'],
  ])('設定と種類を保存できない理由を知らせる %s', async (code, fix) => {
    const home = temp(),
      service = create(home);
    const message = code + ': write failed';
    const fail = () => {
      throw Object.assign(new Error(message), { code });
    };
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sync = vi.spyOn(fs, 'fsyncSync').mockImplementationOnce(fail);
    const defs = await service.definitions();
    const config = home.loadConfig();
    config.claude.model = 'private-value';
    try {
      await expect(service.saveConfig(config)).rejects.toThrow(
        new RegExp('設定.*' + fix),
      );
      const kinds = defs.definitions.kinds.map((k, i) =>
        i === 0 ? { ...k, name: '修正後' } : k,
      );
      const write = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(fail);
      try {
        await expect(
          service.saveDefinitions({ ...defs.definitions, kinds }, defs.version),
        ).rejects.toThrow(new RegExp('種類.*' + fix));
      } finally {
        write.mockRestore();
      }
      expect(log.mock.calls.flat().join(' ')).toContain(message);
      expect(log.mock.calls.flat().join(' ')).not.toContain('private-value');
    } finally {
      sync.mockRestore();
      log.mockRestore();
    }
  });
  it('壊れた行の前後の費用だけを合計する', async () => {
    const home = temp(),
      service = create(home),
      at = new Date().toISOString();
    for (const row of [
      { at, costUsd: 1 },
      null,
      {},
      [],
      { at: 1 },
      { at, costUsd: '4' },
      { at: at.slice(0, 7) + '-invalid', costUsd: 2 },
      { at, costUsd: true },
      { at, costUsd: 'Infinity' },
      { at, costUsd: 'oops' },
      { at, costUsd: [42] },
      { at, costUsd: -3 },
      { at, costUsd: 2 },
    ])
      home.appendJsonl('runs.jsonl', row);
    expect((await service.overview('cached')).spentThisMonthUsd).toBe(9);
  });
  it.each(['false', '23', '[private-value]'])(
    'branch_prefix の型違い %s は項目名だけ表示する',
    async (value) => {
      const home = temp(),
        service = create(home);
      fs.writeFileSync(
        home.file('config.yaml'),
        'defaults: {branch_prefix: ' + value + '}',
      );
      await expect(service.overview('cached')).rejects.toThrow(
        'defaults.branch_prefix',
      );
      await expect(service.overview('cached')).rejects.not.toThrow(
        'private-value',
      );
    },
  );
  it('接頭辞は null と省略時に既定値を使い、空文字なら付けない', () => {
    const home = temp();
    create(home);
    fs.writeFileSync(
      home.file('config.yaml'),
      'defaults: {branch_prefix: null}',
    );
    expect(home.loadConfig().defaults.branch_prefix).toBe('twin/');
    fs.writeFileSync(home.file('config.yaml'), 'defaults: {}');
    expect(home.loadConfig().defaults.branch_prefix).toBe('twin/');
    fs.writeFileSync(home.file('config.yaml'), 'defaults: {branch_prefix: ""}');
    expect(home.loadConfig().defaults.branch_prefix).toBe('');
  });
  it.each(['profile.md', 'definitions.yaml'])(
    '%s の初期化で容量が足りなくても空ファイルを残さない',
    async (name) => {
      const home = temp();
      home.ensure();
      const file = home.file(name);
      fs.unlinkSync(file);
      const write = fs.writeFileSync;
      const mock = vi
        .spyOn(fs, 'writeFileSync')
        .mockImplementation((target) => {
          write(target, '');
          throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
        });
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const service = create(home);
        expect(fs.existsSync(file)).toBe(false);
        await expect(service.overview('cached')).rejects.toThrow('空き容量');
        expect((await service.definitions()).warning).toContain('空き容量');
        expect(log).toHaveBeenCalledOnce();
        expect(log.mock.calls.flat().join(' ')).toContain('ENOSPC');
        mock.mockRestore();
        await service.overview('cached');
        expect(fs.statSync(file).size).toBeGreaterThan(0);
        expect((await service.definitions()).warning).toBeUndefined();
      } finally {
        mock.mockRestore();
        log.mockRestore();
      }
    },
  );
  it('未想定の失敗はコードを添えて準備の案内と種類の警告を揃える', async () => {
    const home = temp();
    const mock = vi.spyOn(fs, 'mkdirSync').mockImplementation(() => {
      throw Object.assign(new Error('private-value'), {
        code: 'EIO',
        syscall: 'mkdir',
      });
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const service = create(home);
      const warning = (await service.definitions()).warning!;
      expect(warning).toContain('EIO');
      expect(warning).not.toMatch(/権限|private-value/);
      await expect(service.overview('cached')).rejects.toThrow(warning);
      expect(log).toHaveBeenCalledOnce();
      expect(log.mock.calls.flat().join(' ')).not.toContain('private-value');
    } finally {
      mock.mockRestore();
      log.mockRestore();
    }
  });
  it('種類の定義は保存先のリンクだけを置き換え、従来の新規ファイルと同じ mode にする', async () => {
    const home = temp(),
      service = create(home),
      file = home.file('definitions.yaml'),
      dest = home.file('other');
    fs.renameSync(file, dest);
    fs.chmodSync(dest, 0o640);
    fs.symlinkSync(dest, file);
    const before = fs.readFileSync(dest);
    const defs = await service.definitions();
    const kinds = defs.definitions.kinds.map((k, i) =>
      i === 0 ? { ...k, name: '変更後' } : k,
    );
    const save = () =>
      service.saveDefinitions({ ...defs.definitions, kinds }, defs.version);
    const mock = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(save()).rejects.toThrow('空き容量');
    } finally {
      mock.mockRestore();
      log.mockRestore();
    }
    expect(fs.readdirSync(home.dir).filter((x) => x.endsWith('.tmp'))).toEqual(
      [],
    );
    expect(fs.readlinkSync(file)).toBe(dest);
    await save();
    expect(fs.lstatSync(file).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(dest)).toEqual(before);
    expect(fs.statSync(file).mode & 0o777).toBe(0o666 & ~process.umask());
  });
});

vi.mock('../src/core/mcp', () => ({
  addMcp: async () => {},
  listMcp: async () => {
    throw new Error('bad header private-value');
  },
}));

it('MCP 追加後の一覧取得失敗は追加済みと伝え、詳細を出さない', async () => {
  const service = make(fakeTracker().tracker);
  await expect(
    service.addMcp({
      name: 'test',
      transport: 'http',
      url: 'https://example.invalid',
      headers: ['X: private-value'],
    }),
  ).rejects.toThrow(/^MCP を追加しましたが、一覧を取得できませんでした$/);
  await expect(service.listMcp()).rejects.toThrow('bad header private-value');
});
