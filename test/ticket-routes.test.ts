import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ROUTES } from '../src/core/domain';
import { TwinHome } from '../src/core/home';
import { TwinService } from '../src/core/service';
import { Tracker, type GhApi } from '../src/core/tracker';
import type { Workspaces } from '../src/core/workspace';
import { buildDiagram } from '../src/renderer/diagram';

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

function setup(initial: { workflow?: string; fails?: boolean }) {
  const state = { ...initial, sha: 'a'.repeat(40) };
  const reads: string[] = [];
  const gh: GhApi = async (method, p) => {
    if (method !== 'GET') throw new Error(`書き込みは起きないはず: ${p}`);
    reads.push(p);
    if (p.startsWith('repos/me/app/branches/'))
      return { commit: { sha: state.sha } };
    if (p.startsWith('repos/me/app/contents/WORKFLOW.md')) {
      if (state.fails) throw new Error('HTTP 500');
      if (state.workflow === undefined)
        throw new Error(`gh api GET ${p}: gh: Not Found (HTTP 404)`);
      return {
        type: 'file',
        encoding: 'base64',
        sha: 'f'.repeat(40),
        content: Buffer.from(state.workflow).toString('base64'),
      };
    }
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
  return { service, state, reads, home };
}

describe('listTickets の route（WORKFLOW.md の手順）', () => {
  it('手順を上書きした repo の記載の修正は、上書きした 4 駅で、いまの駅に描かれる', async () => {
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
    const row = buildDiagram([docs], {
      askOf: () => undefined,
      now: Date.parse('2026-12-08T00:00:00Z'),
    }).groups[0]!.rows[0]!;
    expect(row.cells.find((c) => c.stage === 'problem')?.mark).toBeDefined();
    expect(row.cells.find((c) => c.stage === 'problem')?.first).toBe(true);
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

  it('種類が未判定のチケットは既定のまま', async () => {
    const { service } = setup({ workflow: DOCS_WITH_PROBLEM });
    const untriaged = (await service.listTickets()).find(
      (t) => t.number === 2,
    )!;
    expect(untriaged.route).toEqual(DEFAULT_ROUTES.feature);
  });

  it('ベースブランチが進めば（チャットからの適用でも、GitHub での編集でも）次の一覧に出る。進まないあいだは読み直さない', async () => {
    const { service, state, reads } = setup({});
    await service.listTickets();
    state.workflow = DOCS_WITH_PROBLEM;
    const same = await service.listTickets();
    expect(same.find((t) => t.number === 1)?.route).toEqual(
      DEFAULT_ROUTES.docs,
    );
    expect(
      reads.filter((p) => p.includes('contents/WORKFLOW.md')),
    ).toHaveLength(1);
    state.sha = 'c'.repeat(40);
    const next = await service.listTickets();
    expect(next.find((t) => t.number === 1)?.route).toContain('problem');
  });
});
