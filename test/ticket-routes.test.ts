import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ROUTES } from '../src/core/domain';
import { TwinHome } from '../src/core/home';
import { TwinService } from '../src/core/service';
import { TicketRoutes } from '../src/core/ticket-routes';
import { Tracker, type GhApi } from '../src/core/tracker';
import type { Workspaces } from '../src/core/workspace';
import { stageMarks } from '../src/renderer/stage-mark';

const DOCS_WITH_PROBLEM = [
  '---',
  'routes:',
  '  docs: [problem, implementation, review, report, done]',
  '---',
  '',
].join('\n');

const issue = (n: number, labels: string[]) => ({
  number: n,
  title: `課題${n}`,
  body: '',
  html_url: `https://github.com/me/app/issues/${n}`,
  state: 'open',
  updated_at: `2026-12-07T0${n}:00:00Z`,
  user: { login: 'me' },
  labels: ['twin', ...labels].map((name) => ({ name })),
});

/** sha は WORKFLOW.md の blob sha（中身が変われば変わる） */
function setup(initial: { workflow?: string; fails?: boolean }) {
  const state = { ...initial, sha: 'a'.repeat(40) };
  const reads: string[] = [];
  /** 開くまで、どの読み取りも返さない（いくつ同時に始まったかを見る） */
  let open: () => void = () => {};
  let gate: Promise<void> = Promise.resolve();
  const hold = () => {
    gate = new Promise<void>((r) => (open = r));
    return () => open();
  };
  const gh: GhApi = async (method, p) => {
    if (method !== 'GET') throw new Error(`書き込みは起きないはず: ${p}`);
    reads.push(p);
    await gate;
    if (p.startsWith('repos/me/app/contents/WORKFLOW.md')) {
      if (state.fails) throw new Error('HTTP 500');
      if (state.workflow === undefined)
        throw new Error(`gh api GET ${p}: gh: Not Found (HTTP 404)`);
      return {
        type: 'file',
        encoding: 'base64',
        sha: state.sha,
        content: Buffer.from(state.workflow).toString('base64'),
      };
    }
    if (p === 'repos/me/app/issues/1')
      return issue(1, ['twin:kind/docs', 'twin:problem']);
    if (/^repos\/me\/app\/issues\/\d+\/comments/.test(p)) return [];
    if (p.startsWith('repos/me/app/pulls')) return [];
    if (p === 'user') return { login: 'me' };
    if (p.startsWith('repos/me/app/issues?'))
      return p.includes('state=open')
        ? [
            issue(1, ['twin:kind/docs', 'twin:problem']),
            issue(2, ['twin:problem']),
          ]
        : [];
    throw new Error(`知らない読み取り: ${p}`);
  };
  const home = new TwinHome(
    fs.mkdtempSync(path.join(os.tmpdir(), 'twin-routes-')),
  );
  home.ensure();
  home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
  const service = new TwinService(
    home,
    { onRunEvent: () => {}, onRunState: () => {} },
    { tracker: new Tracker(gh), workspaces: {} as Workspaces },
  );
  return { service, state, reads, home, hold };
}

describe('listTickets の route（WORKFLOW.md の手順）', () => {
  it('手順を上書きした repo の記載の修正は、上書きした手順の段階が、チケットの面の線に出る', async () => {
    const { service } = setup({ workflow: DOCS_WITH_PROBLEM });
    const tickets = await service.listTickets();
    const docs = tickets.find((t) => t.number === 1)!;
    expect(docs.route).toEqual([
      'problem',
      'implementation',
      'review',
      'report',
      'done',
    ]);
    const stages = stageMarks(docs, 'paused').map((m) => m.stage);
    expect(stages).toEqual(docs.route);
  });

  it('WORKFLOW.md が無ければ既定の手順', async () => {
    const { service } = setup({});
    const docs = (await service.listTickets()).find((t) => t.number === 1)!;
    expect(docs.route).toEqual(DEFAULT_ROUTES.docs);
  });

  it('読めなければ既定の手順で、一覧は読めて、原因は記録に残る（同じ原因は繰り返さない）', async () => {
    const { service, home } = setup({ fails: true });
    const first = await service.listTickets();
    await service.listTickets();
    expect(first).toHaveLength(2);
    expect(first.find((t) => t.number === 1)?.route).toEqual(
      DEFAULT_ROUTES.docs,
    );
    const log = fs
      .readdirSync(path.join(home.dir, 'logs'))
      .map((f) => fs.readFileSync(path.join(home.dir, 'logs', f), 'utf8'))
      .join('');
    expect(log.match(/手順を読めなかった/g)).toHaveLength(1);
    expect(log).toContain('HTTP 500');
  });

  it('種類が未判定のチケットは、実行（orchestrator）と同じく、その repo の機能の手順', async () => {
    const { service } = setup({
      workflow:
        '---\nroutes:\n  feature: [problem, implementation, review, done]\n---\n',
    });
    const untriaged = (await service.listTickets()).find(
      (t) => t.number === 2,
    )!;
    expect(untriaged.route).toEqual([
      'problem',
      'implementation',
      'review',
      'done',
    ]);
  });

  it('選んだチケットの詳細（getTicket）も、一覧と同じ手順。手順の読み取りは、ブランチの先頭を引かず、ファイルの 1 回だけ', async () => {
    const { service, reads } = setup({ workflow: DOCS_WITH_PROBLEM });
    const listed = (await service.listTickets()).find((t) => t.number === 1)!;
    const { ticket } = await service.getTicket(listed.id);
    expect(ticket.route).toEqual(listed.route);
    expect(ticket.route).toContain('problem');
    expect(reads.filter((p) => p.includes('/branches/'))).toHaveLength(0);
    expect(reads.filter((p) => p.includes('contents/WORKFLOW.md'))).toEqual([
      'repos/me/app/contents/WORKFLOW.md?ref=refs/heads/main',
      'repos/me/app/contents/WORKFLOW.md?ref=refs/heads/main',
    ]);
  });

  it('ファイルが変われば（チャットからの適用でも、GitHub での編集でも）次の一覧に出る。変わらないあいだは解釈し直さない', async () => {
    const { service, state } = setup({ workflow: DOCS_WITH_PROBLEM });
    await service.listTickets();
    // blob sha が同じなら、中身が違っても（ありえないが）解釈し直さない
    state.workflow =
      '---\nroutes:\n  docs: [implementation, review, report, done]\n---\n';
    const same = await service.listTickets();
    expect(same.find((t) => t.number === 1)?.route).toContain('problem');
    state.sha = 'c'.repeat(40);
    const next = await service.listTickets();
    expect(next.find((t) => t.number === 1)?.route).toEqual([
      'implementation',
      'review',
      'report',
      'done',
    ]);
  });

  it('一覧は、手順の読み取りと Issue の読み取りを同時に始める（待ち合わせは 1 段）', async () => {
    const { service, reads, hold } = setup({ workflow: DOCS_WITH_PROBLEM });
    const release = hold();
    const listing = service.listTickets();
    await new Promise((r) => setTimeout(r, 10));
    expect(reads).toHaveLength(3);
    expect(
      reads.filter((p) => p.includes('contents/WORKFLOW.md')),
    ).toHaveLength(1);
    release();
    expect(await listing).toHaveLength(2);
  });

  it('詳細は、Issue・コメント・本人の名前・PR・手順の読み取りを同時に始める（PR が無ければ 1 段）', async () => {
    const { service, reads, hold } = setup({ workflow: DOCS_WITH_PROBLEM });
    const release = hold();
    const detail = service.getTicket('me/app#1');
    await new Promise((r) => setTimeout(r, 10));
    expect(reads.map((p) => p.split('?')[0]).sort()).toEqual([
      'repos/me/app/contents/WORKFLOW.md',
      'repos/me/app/issues/1',
      'repos/me/app/issues/1/comments',
      'repos/me/app/pulls',
      'user',
    ]);
    release();
    expect((await detail).ticket.route).toContain('problem');
  });

  it('WORKFLOW.md が後から作られても、次の一覧に出る', async () => {
    const { service, state } = setup({});
    await service.listTickets();
    state.workflow = DOCS_WITH_PROBLEM;
    const next = await service.listTickets();
    expect(next.find((t) => t.number === 1)?.route).toContain('problem');
  });
});

describe('TicketRoutes（一覧と詳細を待たせない・読み直しすぎない）', () => {
  const docs = {
    repo: 'me/app',
    kind: 'docs' as const,
    route: ['done' as const],
  };
  const never = () => new Promise<never>(() => {});
  const newHome = () => {
    const home = new TwinHome(
      fs.mkdtempSync(path.join(os.tmpdir(), 'twin-routes-unit-')),
    );
    home.ensure();
    return home;
  };
  const applyDocs = (routes: TicketRoutes) =>
    routes.apply(Promise.resolve([docs]), ['me/app'], 'main');
  const file = (text: string, sha: string) => ({ text, sha });

  it('読み取りが返ってこなくても、上限の時間で、前に読めた手順（無ければ既定）に戻って返す。次の呼び出しで読みを積まない', async () => {
    let hang = false;
    let reads = 0;
    const tracker = {
      getFileWithSha: () => {
        reads++;
        return hang
          ? never()
          : Promise.resolve(file(DOCS_WITH_PROBLEM, 'a'.repeat(40)));
      },
    };
    const routes = new TicketRoutes(tracker, newHome(), 30);
    const first = await applyDocs(routes);
    expect(first[0]!.route).toContain('problem');
    hang = true;
    const t0 = Date.now();
    const again = await applyDocs(routes);
    const again2 = await applyDocs(routes);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(again[0]!.route).toContain('problem');
    expect(again2[0]!.route).toContain('problem');
    expect(reads).toBe(2);
  });

  it('いちども読めていない repo は、止まっていても上限の時間で、渡されたままの手順を返す', async () => {
    const routes = new TicketRoutes({ getFileWithSha: never }, newHome(), 30);
    const t0 = Date.now();
    const [out] = await applyDocs(routes);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(out!.route).toEqual(docs.route);
  });

  it('手順の読み取りは、チケットの読み取りを待たずに始める', async () => {
    let started = false;
    const tracker = {
      getFileWithSha: async () => {
        started = true;
        return file(DOCS_WITH_PROBLEM, 'a'.repeat(40));
      },
    };
    let release: (t: (typeof docs)[]) => void = () => {};
    const tickets = new Promise<(typeof docs)[]>((r) => (release = r));
    const applied = new TicketRoutes(tracker, newHome()).apply(
      tickets,
      ['me/app'],
      'main',
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(started).toBe(true);
    release([docs]);
    expect((await applied)[0]!.route).toContain('problem');
  });

  it('チケットの読み取りが失敗したら、そのまま投げる', async () => {
    const routes = new TicketRoutes(
      { getFileWithSha: async () => file(DOCS_WITH_PROBLEM, 'a') },
      newHome(),
    );
    await expect(
      routes.apply(Promise.reject(new Error('HTTP 500')), ['me/app'], 'main'),
    ).rejects.toThrow('HTTP 500');
  });

  it('解釈できない WORKFLOW.md は、同じ sha では解釈し直さない。通信の失敗は次に読み直す', async () => {
    let read: () => Promise<{ text: string; sha: string }>;
    const tracker = { getFileWithSha: () => read() };
    const broken = file('---\nroutes: [unclosed\n---\n', 'b'.repeat(40));

    const routes = new TicketRoutes(tracker, newHome());
    read = async () => broken;
    expect((await applyDocs(routes))[0]!.route).toEqual(docs.route);
    // 同じ sha で中身だけ直っても（ありえないが）、失敗を覚えているので読み直さない
    read = async () => file(DOCS_WITH_PROBLEM, broken.sha);
    expect((await applyDocs(routes))[0]!.route).toEqual(docs.route);
    read = async () => file(DOCS_WITH_PROBLEM, 'c'.repeat(40));
    expect((await applyDocs(routes))[0]!.route).toContain('problem');

    const other = new TicketRoutes(tracker, newHome());
    read = async () => {
      throw new Error('HTTP 500');
    };
    expect((await applyDocs(other))[0]!.route).toEqual(docs.route);
    read = async () => file(DOCS_WITH_PROBLEM, 'd'.repeat(40));
    expect((await applyDocs(other))[0]!.route).toContain('problem');
  });

  it('repo ごとに、いちばん新しい sha の分だけ覚える（コミットのたびに増えない）', async () => {
    let n = 0;
    const tracker = {
      getFileWithSha: async () =>
        file(DOCS_WITH_PROBLEM, String(n++).padStart(40, '0')),
    };
    const routes = new TicketRoutes(tracker, newHome());
    for (let i = 0; i < 5; i++) await applyDocs(routes);
    const kept = (routes as unknown as { latest: Map<string, unknown> }).latest;
    expect(kept.size).toBe(1);
  });

  it('ベースブランチを切り替えたら、前のブランチの手順や、その読みかけを使わない', async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    const refs: string[] = [];
    let otherFails = true;
    const routes = new TicketRoutes(
      {
        getFileWithSha: async (_repo, _path, ref) => {
          refs.push(ref);
          if (ref === 'refs/heads/main') {
            await gate;
            return file(DOCS_WITH_PROBLEM, 'a'.repeat(40));
          }
          if (otherFails) throw new Error('HTTP 500');
          return file('手順の指定なし', 'b'.repeat(40));
        },
      },
      newHome(),
    );
    const on = async (branch: string) =>
      (await routes.apply(Promise.resolve([docs]), ['me/app'], branch))[0]!
        .route;
    const main = on('main');
    const other = on('other');
    open();
    expect(await main).toContain('problem');
    // main の手順は読めているが、other のものではない
    expect(await other).toEqual(docs.route);
    expect(await on('other')).toEqual(docs.route);
    otherFails = false;
    expect(await on('other')).toEqual(DEFAULT_ROUTES.docs);
    expect(refs).toEqual([
      'refs/heads/main',
      'refs/heads/other',
      'refs/heads/other',
      'refs/heads/other',
    ]);
  });
});
