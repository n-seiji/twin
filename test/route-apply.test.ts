import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  appendChat,
  CHAT_MAX_STORED,
  findProposal,
  loadChat,
} from '../src/core/chat-store';
import { DEFAULT_ROUTES } from '../src/core/domain';
import { TwinHome } from '../src/core/home';
import {
  applyProposal,
  cancelProposal,
  WORKFLOW_FILE,
} from '../src/core/route-apply';
import { TwinService } from '../src/core/service';
import { Tracker, type GhApi } from '../src/core/tracker';
import { DEFAULT_WORKFLOW, parseWorkflow } from '../src/core/workflow';
import type { ChatProposal } from '../src/shared/route-change';
import type { Workspaces } from '../src/core/workspace';
import { fakeGitHub, scriptedAgent } from './helpers';

const ID = '0b5e2d9c-8f6a-4c1e-9d3b-1a2b3c4d5e6f';
const FILE = `---
# 手順の設定
hooks:
  after_create: pnpm install # 依存
merge:
  verify: pnpm test
routes:
  docs: [implementation, review, report]
---

本文
`;

const proposal = (over: Partial<ChatProposal> = {}): ChatProposal => ({
  id: ID,
  repo: 'me/app',
  kind: 'docs',
  before: ['implementation', 'review', 'report', 'done'],
  after: ['report', 'done'],
  baseBranch: 'main',
  autonomy: 'supervised',
  status: 'pending',
  ...over,
});

function setup(opts: { file?: string | undefined; card?: ChatProposal } = {}) {
  const g = fakeGitHub();
  if ('file' in opts ? opts.file !== undefined : true)
    g.setWorkflow(opts.file ?? FILE);
  const home = new TwinHome(
    fs.mkdtempSync(path.join(os.tmpdir(), 'twin-apply-')),
  );
  home.ensure();
  home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
  appendChat(home, [
    {
      role: 'assistant',
      text: '下のカードのボタンを押すと変わります',
      at: '2026-12-07T00:00:00Z',
      proposal: opts.card ?? proposal(),
    },
  ]);
  const writes: string[] = [];
  const hooks: {
    duringRead?: () => Promise<void> | void;
    beforePut?: () => Promise<void> | void;
  } = {};
  const gh: GhApi = async (method, p, body) => {
    if (method !== 'GET') writes.push(`${method} ${p}`);
    if (method === 'GET' && p.includes('/contents/WORKFLOW.md?'))
      await hooks.duringRead?.();
    if (method === 'PUT') await hooks.beforePut?.();
    return g.gh(method, p, body);
  };
  const service = new TwinService(
    home,
    { onRunEvent: () => {}, onRunState: () => {} },
    {
      tracker: new Tracker(gh),
      agent: scriptedAgent([]).agent,
      workspaces: {} as Workspaces,
    },
  );
  return { g, home, service, writes, hooks };
}

describe('applyRouteProposal', () => {
  function failSave() {
    return vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('rename failed'), { code: 'EROFS' });
    });
  }
  it('取り消しが保存できなければ待ったまま残し、再試行できる', async () => {
    const { home, writes } = setup();
    const spy = failSave();
    try {
      expect(() => cancelProposal(home, ID)).toThrow(/読み取り専用/);
    } finally {
      spy.mockRestore();
    }
    expect(findProposal(home, ID)?.status).toBe('pending');
    expect(cancelProposal(home, ID).status).toBe('cancelled');
    expect(writes).toHaveLength(0);
  });
  it('失敗の記録も書けなければ両方の理由を知らせる', async () => {
    const { service, home, writes } = setup({
      card: proposal({ baseBranch: 'other' }),
    });
    const spy = failSave();
    try {
      await expect(service.applyRouteProposal(ID)).rejects.toThrow(
        /ベースブランチ.*読み取り専用/s,
      );
    } finally {
      spy.mockRestore();
    }
    expect(findProposal(home, ID)?.status).toBe('pending');
    expect(writes).toHaveLength(0);
  });
  it('コミット後に記録が失敗しても再度の操作で二重投稿しない', async () => {
    const { service, home, g } = setup();
    const spy = failSave();
    try {
      const done = await service.applyRouteProposal(ID);
      expect(done.status).toBe('applied');
      expect.soft(done.note).toContain('読み取り専用');
    } finally {
      spy.mockRestore();
    }
    expect(findProposal(home, ID)?.status).toBe('pending');
    await expect(service.applyRouteProposal(ID)).rejects.toThrow();
    expect(g.puts).toHaveLength(1);
  });
  it('ベースブランチの WORKFLOW.md の routes.<kind> だけを、blob sha を前提にコミットし、カードを適用済みにする', async () => {
    const { g, service, home, writes } = setup();
    const done = await service.applyRouteProposal(ID);
    expect(done).toMatchObject({
      status: 'applied',
      commitUrl: 'https://github.com/me/app/commit/c0ffee',
    });
    // GitHub への書き込みは、WORKFLOW.md の PUT 1 回だけ
    expect(writes).toEqual([`PUT repos/me/app/contents/${WORKFLOW_FILE}`]);
    const put = g.puts[0]!;
    expect(put.path).toBe('WORKFLOW.md');
    expect(put.body).toMatchObject({
      branch: 'main',
      message: expect.stringMatching(
        /^chore: change the docs route from chat\n\n/,
      ),
    });
    expect(put.body.message).toContain(
      'before: implementation, review, report, done',
    );
    expect(put.body.message).toContain('after: report, done');
    expect(put.body.sha).toBeTypeOf('string');
    // 中身は routes.docs だけが変わる（コメント、ほかのキー、本文はそのまま）
    expect(g.files.get('WORKFLOW.md')).toBe(
      FILE.replace(
        'docs: [implementation, review, report]',
        'docs: [report, done]',
      ),
    );
    // GitHub のベースブランチの先頭から読んでいる（作業用のコピーではない）
    expect(g.contentRefs).toEqual([g.state.baseSha]);
    expect(findProposal(home, ID)).toMatchObject({ status: 'applied' });
    expect(loadChat(home).at(-1)?.proposal?.status).toBe('applied');
  });

  it('WORKFLOW.md が無い repo には、routes だけのファイルを作る。読み込むと、その種類以外は既定のまま', async () => {
    const { g, service } = setup({
      file: undefined,
      card: proposal({
        kind: 'bug',
        before: [...DEFAULT_ROUTES.bug],
        after: ['problem', 'report', 'done'],
      }),
    });
    await service.applyRouteProposal(ID);
    const created = g.files.get('WORKFLOW.md') as string;
    expect(created).toBe('---\nroutes:\n  bug: [problem, report, done]\n---\n');
    // 作るときは sha を付けない
    expect(g.puts[0]?.body.sha).toBeUndefined();
    const wf = parseWorkflow(created, 'WORKFLOW.md');
    expect({
      ...wf,
      routes: DEFAULT_WORKFLOW.routes,
      source: DEFAULT_WORKFLOW.source,
    }).toEqual(DEFAULT_WORKFLOW);
    expect(wf.routes).toEqual({
      ...DEFAULT_ROUTES,
      bug: ['problem', 'report', 'done'],
    });
  });

  it('カードを出したあとに手順が変わっていたら、書かずに失敗のカードにする', async () => {
    const { g, service, home, writes } = setup({
      file: FILE.replace(
        'docs: [implementation, review, report]',
        'docs: [implementation, review, done]',
      ),
    });
    await expect(service.applyRouteProposal(ID)).rejects.toThrow(
      '手順が変わっていました',
    );
    expect(writes).toEqual([]);
    expect(g.puts).toEqual([]);
    expect(findProposal(home, ID)).toMatchObject({
      status: 'failed',
      reason: expect.stringContaining('変更していません'),
    });
  });

  it('待っていないカード（適用済み・やめた・失敗）は動かさない。GitHub も読まない', async () => {
    for (const status of ['applied', 'cancelled', 'failed'] as const) {
      const { service, g, writes } = setup({ card: proposal({ status }) });
      await expect(service.applyRouteProposal(ID)).rejects.toThrow(
        'もう動かせません',
      );
      await expect(service.cancelRouteProposal(ID)).rejects.toThrow(
        'もう動かせません',
      );
      expect(g.contentRefs).toEqual([]);
      expect(writes).toEqual([]);
    }
  });

  it('同じカードを 2 回押しても、2 回目は書かない', async () => {
    const { service, g } = setup();
    await service.applyRouteProposal(ID);
    await expect(service.applyRouteProposal(ID)).rejects.toThrow('適用済み');
    expect(g.puts).toHaveLength(1);
  });

  it('会話に無い id と、id でない値は断る（自由な値は受け取らない）', async () => {
    const { service, writes } = setup();
    await expect(
      service.applyRouteProposal('11111111-1111-1111-1111-111111111111'),
    ).rejects.toThrow('会話に残っていません');
    for (const bad of [
      { repo: 'me/app', kind: 'docs', stages: ['done'] },
      'docs',
      '../../etc/passwd',
      `${ID}\n`,
      undefined,
      42,
    ])
      await expect(service.applyRouteProposal(bad as never)).rejects.toThrow(
        'id の形が違います',
      );
    expect(writes).toEqual([]);
  });

  it('保存されたカードが壊れていても（種類が routes 以外を指す、知らないステージ）、カードとして読まれない', async () => {
    const { home, service, writes } = setup({
      card: { ...proposal(), kind: 'merge', after: ['hacked'] } as never,
    });
    expect(findProposal(home, ID)).toBeUndefined();
    await expect(service.applyRouteProposal(ID)).rejects.toThrow(
      '会話に残っていません',
    );
    expect(writes).toEqual([]);
  });

  it('設定に無い repo のカードは、適用のときにも断る', async () => {
    const { service, home, writes } = setup({
      card: proposal({ repo: 'evil/app' }),
    });
    await expect(service.applyRouteProposal(ID)).rejects.toThrow();
    expect(writes).toEqual([]);
    expect(findProposal(home, ID)?.status).toBe('failed');
  });

  it('決まりを破るカードは、適用のときにも断る（implementation があるのに review が無い）', async () => {
    const { service, home, writes } = setup({
      card: proposal({ after: ['implementation', 'report', 'done'] }),
    });
    await expect(service.applyRouteProposal(ID)).rejects.toThrow(
      'review も要ります',
    );
    expect(writes).toEqual([]);
    expect(findProposal(home, ID)?.status).toBe('failed');
  });

  it('ベースブランチが保護されていて GitHub が断ったら、平易な理由を出し、ほかの経路は使わない', async () => {
    const { g, service, home, writes } = setup();
    g.state.putError =
      'Protected branch update failed for refs/heads/main. (HTTP 409)';
    await expect(service.applyRouteProposal(ID)).rejects.toThrow(
      '保護されている',
    );
    const card = findProposal(home, ID);
    expect(card?.status).toBe('failed');
    expect(card?.reason).toContain('保護されている');
    expect(card?.reason).toContain('ほかの経路では書きません');
    // PUT を 1 回試しただけで、ブランチ、PR、ほかのファイルへは書いていない
    expect(writes).toEqual([`PUT repos/me/app/contents/${WORKFLOW_FILE}`]);
    expect(g.puts).toEqual([]);
  });

  it('読んだあとにファイルが変わったら、GitHub が断り、上書きしない', async () => {
    const g = fakeGitHub();
    g.setWorkflow(FILE);
    const racing: GhApi = async (method, p, body) => {
      const r = await g.gh(method, p, body);
      // 読んだ直後に、別の人が WORKFLOW.md を変えた
      if (method === 'GET' && p.includes('/contents/WORKFLOW.md'))
        g.setWorkflow(FILE.replace('pnpm test', 'pnpm check'));
      return r;
    };
    const home = new TwinHome(
      fs.mkdtempSync(path.join(os.tmpdir(), 'twin-apply-')),
    );
    home.ensure();
    home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
    appendChat(home, [
      { role: 'assistant', text: 'x', at: 'a', proposal: proposal() },
    ]);
    await expect(
      applyProposal({ tracker: new Tracker(racing), home }, ID),
    ).rejects.toThrow('上書きしていません');
    expect(g.files.get('WORKFLOW.md')).toContain('pnpm check');
    expect(g.files.get('WORKFLOW.md')).toContain(
      'docs: [implementation, review, report]',
    );
    expect(findProposal(home, ID)?.status).toBe('failed');
  });

  it('routes 以外のキーは、どう頼んでも変わらない（変わる提案を作る道が無い）', async () => {
    // 適用が書くのは editRoute の結果だけで、その事後確認が routes 以外の変化を拒む。ここでは結果を読み込んで確かめる
    const { g, service } = setup();
    await service.applyRouteProposal(ID);
    const before = parseWorkflow(FILE, 'x');
    const after = parseWorkflow(g.files.get('WORKFLOW.md') as string, 'x');
    expect({ ...after, routes: before.routes }).toEqual(before);
  });
});

describe('cancelRouteProposal', () => {
  it('やめたカードにして、何も書かない', async () => {
    const { service, home, writes, g } = setup();
    expect(await service.cancelRouteProposal(ID)).toMatchObject({
      status: 'cancelled',
    });
    expect(findProposal(home, ID)?.status).toBe('cancelled');
    expect(writes).toEqual([]);
    expect(g.contentRefs).toEqual([]);
    expect(() => cancelProposal(home, ID)).toThrow('もう動かせません');
  });
});

describe('設定が変わったとき（カードが言ったことが嘘にならないように）', () => {
  it.each([
    ['種類の既定の手順', '手順が変わっていました'],
    ['任せ方', '任せ方の設定が変わりました'],
    ['ベースブランチ', 'ベースブランチの設定が変わりました'],
    ['対象リポジトリ', 'me/app が対象から外れました'],
  ] as const)(
    'WORKFLOW.md の取得中に%sが変わったら、書かずに再提案を促す',
    async (change, reason) => {
      const { service, home, hooks, writes } = setup({ file: undefined });
      hooks.duringRead = async () => {
        const config = home.loadConfig();
        switch (change) {
          case '種類の既定の手順': {
            const { definitions, version } = structuredClone(
              await service.definitions(),
            );
            definitions.kinds.find((k) => k.id === 'docs')!.route = [
              'problem',
              'report',
              'done',
            ];
            await service.saveDefinitions(definitions, version);
            break;
          }
          case '任せ方':
            home.saveConfig({ ...config, autonomy: 'assist' });
            break;
          case 'ベースブランチ':
            home.saveConfig({
              ...config,
              defaults: { ...config.defaults, base_branch: 'develop' },
            });
            break;
          case '対象リポジトリ':
            home.saveConfig({ ...config, repos: ['me/other'] });
            break;
        }
      };
      await expect(service.applyRouteProposal(ID)).rejects.toThrow(reason);
      expect(writes).toEqual([]);
      expect(findProposal(home, ID)).toMatchObject({
        status: 'failed',
        reason: expect.stringContaining('もう一度頼んでください'),
      });
    },
  );

  it('取得中に前提が変わらなければ、既定の手順からの変更を1回だけ書く', async () => {
    const { service, writes } = setup({ file: undefined });
    expect((await service.applyRouteProposal(ID)).status).toBe('applied');
    expect(writes).toEqual([`PUT repos/me/app/contents/${WORKFLOW_FILE}`]);
  });

  it('ベースブランチの設定がカードのときと違えば、書かずに失敗にする', async () => {
    const { service, home, writes, g } = setup();
    home.saveConfig({
      ...home.loadConfig(),
      defaults: { ...home.loadConfig().defaults, base_branch: 'develop' },
    });
    await expect(service.applyRouteProposal(ID)).rejects.toThrow(
      'ベースブランチの設定が変わりました',
    );
    expect(writes).toEqual([]);
    expect(g.contentRefs).toEqual([]);
    expect(findProposal(home, ID)?.status).toBe('failed');
  });

  it('任せ方の設定がカードのときと違えば、書かずに失敗にする（PR のマージの文が変わるため）', async () => {
    const { service, home, writes } = setup();
    home.saveConfig({ ...home.loadConfig(), autonomy: 'dark' });
    await expect(service.applyRouteProposal(ID)).rejects.toThrow(
      '任せ方の設定が変わりました',
    );
    expect(writes).toEqual([]);
    expect(findProposal(home, ID)?.status).toBe('failed');
  });
});

describe('失敗した段階を言い分ける', () => {
  // routes.docs の値にアンカーがあり、別のキーが別名で参照している。書き換えると別名の先も変わるので、書き換え後の確認が止める
  const ALIASED =
    '---\nroutes:\n  docs: &d [implementation, review, report]\n  bug: *d\n---\n';

  it('書き換えを取りやめたときは、GitHub には何も書いていないと言う（GitHub の失敗として言わない）', async () => {
    const { service, home, writes, g } = setup({ file: ALIASED });
    await expect(service.applyRouteProposal(ID)).rejects.toThrow(
      'GitHub には何も書いていません',
    );
    const card = findProposal(home, ID);
    expect(card?.status).toBe('failed');
    expect(card?.reason).toContain('routes 以外が変わってしまうため');
    expect(card?.reason).not.toContain('GitHub に書けませんでした');
    expect(writes).toEqual([]);
    expect(g.puts).toEqual([]);
    expect(g.files.get('WORKFLOW.md')).toBe(ALIASED);
  });

  it('PUT が断られたときは、GitHub に書けなかったと言う', async () => {
    const { service, home, g } = setup();
    g.state.putError = 'HTTP 500';
    await expect(service.applyRouteProposal(ID)).rejects.toThrow(
      'GitHub に書けませんでした',
    );
    expect(findProposal(home, ID)?.reason).not.toContain('何も書いていません');
  });
});

describe('適用ややめるの同時の操作', () => {
  /** PUT が終わるのを、テストが許すまで待たせる */
  const gate = () => {
    let open!: () => void;
    const wait = new Promise<void>((r) => (open = r));
    return { wait, open };
  };

  it('適用の途中でやめても、適用の結果を消さない。やめるは、適用が済んでから「もう動かせません」と断られる', async () => {
    const { service, home, hooks, g } = setup();
    const put = gate();
    hooks.beforePut = () => put.wait;
    const applying = service.applyRouteProposal(ID);
    const cancelling = service.cancelRouteProposal(ID);
    const outcome = cancelling.then(
      () => 'cancelled',
      (e: Error) => e.message,
    );
    // 適用が PUT を待っているあいだ、やめるは動いていない（カードはまだ待っているまま）
    await new Promise((r) => setTimeout(r, 20));
    expect(findProposal(home, ID)?.status).toBe('pending');
    put.open();
    expect(await applying).toMatchObject({ status: 'applied' });
    expect(await outcome).toContain('適用済み');
    expect(findProposal(home, ID)?.status).toBe('applied');
    expect(g.puts).toHaveLength(1);
  });

  it('やめたあとに押された適用は、書かない', async () => {
    const { service, home, g, writes } = setup();
    const cancelling = service.cancelRouteProposal(ID);
    const applying = service.applyRouteProposal(ID);
    await cancelling;
    await expect(applying).rejects.toThrow('やめたもの');
    expect(findProposal(home, ID)?.status).toBe('cancelled');
    expect(writes).toEqual([]);
    expect(g.puts).toEqual([]);
  });

  it('同時に 2 回押された適用は、書き込みを 1 回だけにする（2 回目は、適用済みと断られる）', async () => {
    const { service, g } = setup();
    const results = await Promise.allSettled([
      service.applyRouteProposal(ID),
      service.applyRouteProposal(ID),
    ]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(g.puts).toHaveLength(1);
  });

  it('前の操作が失敗しても、次の操作は動く', async () => {
    const { service, g } = setup();
    g.state.putError = 'HTTP 500';
    await expect(service.applyRouteProposal(ID)).rejects.toThrow();
    await expect(service.cancelRouteProposal(ID)).rejects.toThrow(
      '失敗したもの',
    );
  });
});

describe('コミットのあとのカードの更新', () => {
  it('書き込みの途中で会話が長くなって古い側が削られても、待っているカードは残り、適用済みになる', async () => {
    const { service, home, hooks, g } = setup();
    hooks.beforePut = () =>
      appendChat(
        home,
        Array.from({ length: CHAT_MAX_STORED + 50 }, (_, i) => ({
          role: 'user' as const,
          text: `m${i}`,
          at: '2026-12-07T00:00:00Z',
        })),
      );
    const done = await service.applyRouteProposal(ID);
    expect(done).toMatchObject({ status: 'applied' });
    expect(done.note).toBeUndefined();
    expect(findProposal(home, ID)).toMatchObject({
      status: 'applied',
      commitUrl: 'https://github.com/me/app/commit/c0ffee',
    });
    expect(g.puts).toHaveLength(1);
  });

  it('コミット後の読み取り失敗では会話の記録だけが変わっていないと伝える', async () => {
    const { service, home, hooks } = setup();
    hooks.beforePut = () => {
      fs.rmSync(home.file('chat.jsonl'));
      fs.mkdirSync(home.file('chat.jsonl'));
    };
    const done = await service.applyRouteProposal(ID);
    expect(done.status).toBe('applied');
    expect(done.note).toMatch(
      /コミットは済んでいます.*chat\.jsonl.*このファイルの記録は変更していません/,
    );
  });
  it('コミットは済んだのにカードを更新できなかったら、エラーにせず、コミットの結果と注意を返す', async () => {
    const { service, home, hooks, g } = setup();
    hooks.beforePut = () => {
      fs.rmSync(home.file('chat.jsonl'));
    };
    const done = await service.applyRouteProposal(ID);
    expect(g.puts).toHaveLength(1);
    expect(done).toMatchObject({
      status: 'applied',
      commitUrl: 'https://github.com/me/app/commit/c0ffee',
    });
    expect(done.note).toContain('コミットは済んでいます');
    expect(done.note).toContain('カードの記録を更新できませんでした');
  });
});
