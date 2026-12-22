import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  kindFromLabels,
  labelDefs,
  labelsForKind,
  routeFor,
  routesOf,
  widenKind,
} from '../src/core/domain';
import { DefinitionsStore } from '../src/core/definitions';
import { TwinHome } from '../src/core/home';
import { runTicket } from '../src/core/orchestrator';
import {
  isTriageOutput,
  stagePrompt,
  triagePrompt,
  triageSchema,
} from '../src/core/prompts';
import { TwinService } from '../src/core/service';
import { Tracker, type GhApi } from '../src/core/tracker';
import { parseWorkflow } from '../src/core/workflow';
import {
  DEFAULT_DEFINITIONS,
  type Definitions,
  type KindDef,
} from '../src/shared/definitions';
import type { RunEvent } from '../src/shared/types';
import { stationName, stationNoun } from '../src/renderer/home';
import { summarizeJourney } from '../src/renderer/journey';
import { buildProcedure } from '../src/renderer/procedure';
import { reviewEntryLabel } from '../src/renderer/review-entry';
import {
  advance,
  fakeExec,
  fakeGitHub,
  fakeWorkspaces,
  scriptedAgent,
} from './helpers';

const seedDefinitions = (home: TwinHome, defs: Definitions) => {
  const store = new DefinitionsStore(home);
  store.save(defs, store.state().version);
};

/** 本人が定義した種類: 調査（既定と同じ印）の代わりに「リサーチ」、コードを変える「整理」、既定の機能 */
const research: KindDef = {
  id: 'research',
  name: 'リサーチ',
  definition: '市場や競合を調べて報告する',
  icon: 'chart',
  route: ['problem', 'report', 'done'],
  changes: 'none',
};
const refactor: KindDef = {
  id: 'refactor',
  name: '整理',
  definition: '動きを変えずに中を整える',
  icon: 'wrench',
  color: 'orange',
  route: ['problem', 'implementation', 'review', 'report', 'done'],
  changes: 'code',
};
const feature = DEFAULT_DEFINITIONS.kinds[0] as KindDef;
const custom: Definitions = {
  kinds: [feature, refactor, research],
  priority: DEFAULT_DEFINITIONS.priority,
};
const kinds = custom.kinds;

describe('種類のラベル（定義にあるものだけが種類）', () => {
  it('定義にある種類のラベルを読み、定義に無い種類のラベルは未判定として扱う', () => {
    expect(kindFromLabels(['twin', 'twin:kind/refactor'], kinds)).toBe(
      'refactor',
    );
    expect(kindFromLabels(['twin', 'twin:kind/bug'], kinds)).toBeUndefined();
  });

  it('種類を付けるとき、定義から消えた種類のラベルも外す', () => {
    expect(
      labelsForKind(['twin', 'twin:kind/bug', 'twin:review'], 'refactor'),
    ).toEqual(['twin', 'twin:review', 'twin:kind/refactor']);
  });

  it('作るラベルは定義の種類。説明に入るのは名前だけ（定義の文は出さない）', () => {
    const defs = labelDefs(kinds);
    expect(defs.map((d) => d.name)).toContain('twin:kind/refactor');
    expect(defs.map((d) => d.name)).not.toContain('twin:kind/bug');
    // 定義の文は本人の私的な文なので、GitHub のラベルの説明には出さない（名前だけ）
    expect(defs.find((d) => d.name === 'twin:kind/research')?.description).toBe(
      '種類: リサーチ',
    );
    expect(
      defs.every((d) => d.description.length <= 100),
      'GitHub のラベルの説明の上限',
    ).toBe(true);
  });
});

describe('手順', () => {
  const routes = routesOf(kinds);

  it('種類の既定の手順は定義の route。未判定、手順に無い種類は、定義の先頭の種類の手順', () => {
    expect(routeFor('refactor', routes)).toEqual(refactor.route);
    expect(routeFor(undefined, routes)).toEqual(feature.route);
    expect(routeFor('bug', routes)).toEqual(feature.route);
  });

  it('定義に無い種類の id が、Object のプロパティ名（constructor）でも、定義の先頭の種類の手順になる', () => {
    expect(routeFor('constructor', routesOf(kinds))).toEqual(feature.route);
    expect(widenKind('constructor', 'review', routesOf(kinds), kinds)).toBe(
      undefined,
    );
  });

  it('戻り先が手順に無いとき、コードを変える種類のうち、含む最小の手順へ広げる', () => {
    expect(widenKind('refactor', 'solutions', routes, kinds)).toBe('feature');
    expect(widenKind('refactor', 'review', routes, kinds)).toBeUndefined();
  });

  it('仕様の段階が要る戻りは、既定の feature（仕様を含む唯一の種類）へ広げる', () => {
    expect(feature.route).toContain('spec');
    expect(widenKind('refactor', 'spec', routes, kinds)).toBe('feature');
  });

  it('変更を作らない種類から広げるときは、コードを変える種類のうち、いちばん長い手順へ（名前でなく changes で決まる）', () => {
    expect(widenKind('research', 'implementation', routes, kinds)).toBe(
      'feature',
    );
    expect(widenKind('research', 'problem', routes, kinds)).toBeUndefined();
  });

  it('WORKFLOW.md の routes.<id> は、定義の id で上書きできる。定義に無い id は読まない', () => {
    const w = parseWorkflow(
      '---\nroutes:\n  refactor: [implementation, review]\n  bug: [report]\n---\n',
      'test',
      kinds,
    );
    expect(w.routes.refactor).toEqual(['implementation', 'review', 'done']);
    expect(w.routes.bug).toBeUndefined();
    expect(w.routes.research).toEqual(research.route);
  });

  it('変更を作らない種類（changes: none）に実装を入れる上書きは、無視して理由を返す', () => {
    const w = parseWorkflow(
      '---\nroutes:\n  research: [problem, implementation, review]\n---\n',
      'test',
      kinds,
    );
    expect(w.routes.research).toEqual(research.route);
    expect(w.ignoredRoutes).toEqual([
      { kind: 'research', reason: expect.stringContaining('implementation') },
    ]);
  });
});

describe('振り分けのプロンプトと答えの検証', () => {
  const ticket = {
    id: 'me/app#1',
    title: '競合を調べたい',
    body: '',
    url: 'https://github.com/me/app/issues/1',
  } as never;

  it('定義の id・名前・定義を、1 つずつ載せる', () => {
    const p = triagePrompt({ ticket, comments: [], kinds });
    for (const k of kinds) {
      expect(p).toContain(k.id);
      expect(p).toContain(k.name);
      expect(p).toContain(k.definition);
    }
    expect(p).not.toContain('investigation');
    expect(p).not.toContain('docs');
  });

  it('答えの種類は定義の id だけ（スキーマと検証の両方）', () => {
    expect(triageSchema(kinds).properties.kind.enum).toEqual([
      'feature',
      'refactor',
      'research',
    ]);
    const base = { reason: 'r', goal: 'g', smallest_change: 's' };
    expect(isTriageOutput({ ...base, kind: 'refactor' }, kinds)).toBe(true);
    expect(isTriageOutput({ ...base, kind: 'bug' }, kinds)).toBe(false);
    expect(isTriageOutput({ ...base, kind: 'bug' })).toBe(true);
  });

  it('変更を作らない種類のステージは、調べて報告する案内になる（種類の id は関係ない）', () => {
    const t = { id: 'me/app#1', title: 't', body: '', url: '' } as never;
    const input = {
      ticket: t,
      stage: 'problem',
      comments: [],
      workspace: '/w',
      branch: 'b',
      baseBranch: 'main',
      autonomy: 'supervised',
      repoInstructions: '',
      notes: [],
      kinds,
    } as const;
    expect(stagePrompt({ ...input, kind: 'research' })).toContain(
      'コミット、push、PR は出さない',
    );
    expect(stagePrompt({ ...input, kind: 'refactor' })).not.toContain(
      'コミット、push、PR は出さない',
    );
  });
});

describe('画面の言い方（変更を作らない種類）', () => {
  it('段階の名前は、種類の名前か、中立の言い方。「調査」を決め打ちしない', () => {
    expect(stationName('problem', 'research', kinds)).toBe('調べる');
    expect(stationNoun('problem', 'research', kinds)).toBe('リサーチ');
    expect(stationNoun('report', 'research', kinds)).toBe('報告');
    expect(stationName('problem', 'refactor', kinds)).toBe('課題');
  });

  it('経緯の頭と、報告のコメントは、種類の名前で言う', () => {
    const t = { kind: 'research', needsHuman: false } as never;
    const reported = [
      {
        byTwin: true,
        marker: {
          kind: 'stage',
          attrs: { stage: 'report', outcome: 'advance' },
        },
      },
    ] as never;
    expect(summarizeJourney(t, reported, [], kinds)).toEqual([
      'リサーチとして受けた（コードは変えず、報告だけする）',
      'リサーチの報告を Issue にコメントした',
    ]);
  });

  it('「変更を見る」は、変更を作らない種類には出さない', () => {
    const t = (kind: string) =>
      ({
        kind,
        state: 'open',
        stage: 'review',
        route: ['problem', 'implementation', 'review', 'done'],
      }) as never;
    expect(reviewEntryLabel(t('refactor'), [], kinds)).toBe('変更を見る');
    expect(reviewEntryLabel(t('research'), [], kinds)).toBeUndefined();
  });

  it('手順の画面は、定義の種類を、定義の順に並べる', () => {
    const routesOfRepo = { repo: 'me/app', routes: routesOf(kinds) };
    const [block] = buildProcedure([routesOfRepo], kinds).repos;
    expect('lines' in block! && block.lines.map((l) => l.name)).toEqual([
      '機能',
      '整理',
      'リサーチ',
    ]);
  });
});

// ---- tracker と実行 ----

describe('チケットの種類（tracker）', () => {
  const issue = (labels: string[]) => ({
    number: 1,
    title: 't',
    body: '',
    html_url: 'u',
    state: 'open',
    user: { login: 'me' },
    updated_at: '2026-12-01T00:00:00Z',
    labels: labels.map((name) => ({ name })),
  });
  const gh =
    (labels: string[]): GhApi =>
    async () =>
      issue(labels);

  it('定義から消した種類のラベルが付いたチケットは、種類が未判定で、定義の先頭の種類の手順', async () => {
    const t = new Tracker(gh(['twin', 'twin:kind/bug']), () => kinds);
    const ticket = await t.getTicket({ repo: 'me/app', number: 1 });
    expect(ticket.kind).toBeUndefined();
    expect(ticket.route).toEqual(feature.route);
  });

  it('定義の種類のラベルは、その種類の手順', async () => {
    const t = new Tracker(gh(['twin', 'twin:kind/research']), () => kinds);
    const ticket = await t.getTicket({ repo: 'me/app', number: 1 });
    expect(ticket.kind).toBe('research');
    expect(ticket.route).toEqual(research.route);
  });
});

describe('実行（orchestrator）', () => {
  let home: TwinHome;
  let workspace: string;
  const workspaces = fakeWorkspaces(() => workspace);
  beforeEach(() => {
    home = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-kinds-')));
    home.ensure();
    home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-kinds-ws-'));
  });
  const run = (
    gh: GhApi,
    agent: ReturnType<typeof scriptedAgent>['agent'],
    events: RunEvent[] = [],
  ) =>
    runTicket(
      { repo: 'me/app', number: 1 },
      {
        tracker: new Tracker(gh, () => kinds),
        workspaces,
        home,
        auth: { mode: 'subscription' },
        signal: new AbortController().signal,
        emit: (e) => events.push(e),
        agent,
        exec: fakeExec().exec,
        definitions: custom,
      },
    );
  const triaged = (kind: string) => ({
    kind,
    reason: '競合を調べる依頼',
    goal: '競合の一覧を知る',
    smallest_change: '調べるだけ',
  });

  it('定義にある種類で振り分け、その種類のラベルを付ける。振り分けのプロンプトは定義から作られる', async () => {
    const g = fakeGitHub();
    g.issue.labels = [{ name: 'twin' }];
    const { agent, calls } = scriptedAgent([
      triaged('research'),
      advance('調べた'),
      advance('まとめ'),
    ]);
    expect(await run(g.gh, agent)).toBe('done');
    expect(calls[0]?.prompt).toContain('市場や競合を調べて報告する');
    expect(g.comments[0]?.body).toContain('twin:triage kind=research');
    expect(g.comments[0]?.body).toContain('リサーチ');
    expect(g.issue.labels.map((l) => l.name)).toContain('twin:kind/research');
  });

  it('定義に無い種類を答えたら、種類のラベルを付けず、理由を記録して止まる', async () => {
    const g = fakeGitHub();
    g.issue.labels = [{ name: 'twin' }];
    const events: RunEvent[] = [];
    const { agent } = scriptedAgent([triaged('bug')]);
    expect(await run(g.gh, agent, events)).toBe('failed');
    expect(g.issue.labels.map((l) => l.name)).toEqual(['twin']);
    expect(g.comments).toHaveLength(0);
    expect(events.map((e) => e.text).join('\n')).toContain(
      '定義に無い種類「bug」',
    );
  });

  it('changes: none の種類は、種類の id が何でも、コミット・push・PR を止める', async () => {
    const g = fakeGitHub();
    g.issue.labels = [{ name: 'twin' }, { name: 'twin:kind/research' }];
    const { agent, calls } = scriptedAgent([
      advance('調べた'),
      advance('まとめ'),
    ]);
    expect(await run(g.gh, agent)).toBe('done');
    expect(calls.every((c) => c.guard.noDelivery === true)).toBe(true);
  });

  it('報告だけの種類のブランチにコミットや push が見つかったら、その種類の名前で記録する（「調査」と決め打ちしない）', async () => {
    const g = fakeGitHub();
    g.issue.labels = [{ name: 'twin' }, { name: 'twin:kind/research' }];
    const events: RunEvent[] = [];
    const { agent } = scriptedAgent([advance('調べた'), advance('まとめ')]);
    await runTicket(
      { repo: 'me/app', number: 1 },
      {
        tracker: new Tracker(g.gh, () => kinds),
        workspaces,
        home,
        auth: { mode: 'subscription' },
        signal: new AbortController().signal,
        emit: (e) => events.push(e),
        agent,
        exec: fakeExec({ ahead: 2, pushed: 'abc refs/heads/twin/app-1' }).exec,
        definitions: custom,
      },
    );
    const errors = events.filter((e) => e.kind === 'error').map((e) => e.text);
    expect(errors.length).toBeGreaterThanOrEqual(2);
    for (const text of errors) {
      expect(text).toContain('リサーチ');
      expect(text).not.toContain('調査');
    }
  });

  it('コードを変える種類は止めない（結果共有を除く）', async () => {
    const g = fakeGitHub();
    g.issue.labels = [{ name: 'twin' }, { name: 'twin:kind/refactor' }];
    const { agent, calls } = scriptedAgent([
      () => ({ ok: false, error: 'stop-here' }),
    ]);
    await run(g.gh, agent);
    expect(calls[0]?.guard.noDelivery).toBeUndefined();
  });

  it('定義から消した種類のラベルが付いたチケットが、まだ何も進めていなければ、振り分け直す', async () => {
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/bug' },
      { name: 'twin:implementation' },
    ];
    const { agent, calls } = scriptedAgent([
      triaged('refactor'),
      () => ({ ok: false, error: 'stop-here' }),
    ]);
    await run(g.gh, agent);
    expect(calls[0]?.guard.readOnly).toBe(true);
    expect(g.issue.labels.map((l) => l.name)).toEqual([
      'twin',
      'twin:implementation',
      'twin:kind/refactor',
    ]);
    expect(calls[1]?.prompt).toContain('今の段階: ④ 実装');
  });

  it('定義から消した種類のラベルが付いたチケットが、もう進んでいれば（ステージのコメントがある）、振り分け直さず、本人に種類を選んでもらう', async () => {
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/investigation' },
      { name: 'twin:problem' },
    ];
    g.reply(
      '<!-- twin:stage stage=problem run=r1 outcome=advance -->\n### problem\n\n成果',
    );
    const events: RunEvent[] = [];
    const { agent, calls } = scriptedAgent([triaged('refactor')]);
    expect(await run(g.gh, agent, events)).toBe('escalated');
    expect(calls).toHaveLength(0);
    expect(g.issue.labels.map((l) => l.name)).toEqual([
      'twin',
      'twin:kind/investigation',
      'twin:problem',
      'twin:needs-human',
    ]);
    const text = events.map((e) => e.text).join('\n');
    expect(text).toContain('twin:kind/investigation');
    expect(text).toContain('種類');
    // 本人が返す前にもう一度走らせても、同じ理由で待つだけ
    expect(await run(g.gh, scriptedAgent([]).agent)).toBe('waiting');
  });

  it('実行の途中で定義が書き換わっても、この実行は開始時の定義で種類を読む（報告だけの種類が、途中でコードを変える扱いにならない）', async () => {
    const g = fakeGitHub();
    g.issue.labels = [{ name: 'twin' }, { name: 'twin:kind/research' }];
    // チケットを読んだ直後に、本人が definitions.yaml から「リサーチ」を消した
    let live: readonly KindDef[] = kinds;
    let reads = 0;
    const gh: GhApi = async (method, url, body) => {
      const r = await g.gh(method, url, body);
      if (method === 'GET' && url === 'repos/me/app/issues/1' && ++reads === 1)
        live = [feature, refactor];
      return r;
    };
    const { agent, calls } = scriptedAgent([
      () => ({ ok: false, error: 'stop-here' }),
    ]);
    await runTicket(
      { repo: 'me/app', number: 1 },
      {
        tracker: new Tracker(gh, () => live),
        workspaces,
        home,
        auth: { mode: 'subscription' },
        signal: new AbortController().signal,
        emit: () => {},
        agent,
        exec: fakeExec().exec,
        definitions: custom,
      },
    );
    expect(calls[0]?.guard.readOnly).toBeUndefined();
    expect(calls[0]?.guard.noDelivery).toBe(true);
  });

  it('消えた種類のチケットに、本人が種類を選ぶと、返答待ちが解けて続けられる', async () => {
    const g = fakeGitHub();
    g.issue.labels = [
      { name: 'twin' },
      { name: 'twin:kind/investigation' },
      { name: 'twin:problem' },
      { name: 'twin:needs-human' },
    ];
    seedDefinitions(home, custom);
    const service = new TwinService(
      home,
      { onRunEvent: () => {}, onRunState: () => {} },
      { tracker: new Tracker(g.gh, () => kinds) },
    );
    await service.setTicketKind('me/app#1', 'refactor');
    expect(g.issue.labels.map((l) => l.name)).toEqual([
      'twin',
      'twin:problem',
      'twin:kind/refactor',
    ]);
  });
});

// ---- RPC ----

describe('種類の定義の RPC', () => {
  const setup = () => {
    const home = new TwinHome(
      fs.mkdtempSync(path.join(os.tmpdir(), 'twin-rpc-')),
    );
    home.ensure();
    const g = fakeGitHub();
    const service = new TwinService(
      home,
      { onRunEvent: () => {}, onRunState: () => {} },
      { tracker: new Tracker(g.gh) },
    );
    return { home, service };
  };

  it('初回は既定の定義を返す（画面が受け取る型に icon と color が入る）', async () => {
    const { service } = setup();
    const s = await service.definitions();
    expect(s.warning).toBeUndefined();
    expect(s.definitions.kinds.map((k) => k.id)).toEqual([
      'feature',
      'bug',
      'docs',
      'investigation',
    ]);
    expect(s.definitions.kinds[3]).toMatchObject({
      icon: 'search',
      color: 'purple',
      changes: 'none',
    });
  });

  it('ファイルに書かれた定義は、次に読んだときに反映される（priority の文も残る）', async () => {
    const { home, service } = setup();
    const next: Definitions = {
      kinds: [refactor, research],
      priority: { urgent: '今日中', important: '大事' },
    };
    seedDefinitions(home, next);
    expect((await service.definitions()).definitions).toEqual(next);
  });

  it('誤った定義は書かずに理由で断る', () => {
    const { home } = setup();
    const before = fs.readFileSync(home.file('definitions.yaml'), 'utf8');
    expect(() =>
      seedDefinitions(home, {
        kinds: [{ ...refactor, icon: 'rocket' as never }],
        priority: DEFAULT_DEFINITIONS.priority,
      }),
    ).toThrow(/icon/);
    expect(fs.readFileSync(home.file('definitions.yaml'), 'utf8')).toBe(before);
  });

  it('種類を変える操作は、定義にある種類だけ受ける', async () => {
    const { home, service } = setup();
    seedDefinitions(home, custom);
    await expect(service.setTicketKind('me/app#1', 'bug')).rejects.toThrow(
      '知らない種類',
    );
  });

  it('画面から保存すると、ファイルに反映され、コメントと priority の文は変わらない', async () => {
    const { home, service } = setup();
    const file = home.file('definitions.yaml');
    const before = fs.readFileSync(file, 'utf8');
    const read = await service.definitions();
    const current = read.definitions;
    const state = await service.saveDefinitions(
      {
        ...current,
        kinds: [
          { ...current.kinds[0]!, name: '新機能', color: undefined },
          ...current.kinds.slice(1),
          refactor,
        ],
      },
      read.version,
    );
    expect(state.definitions.kinds.map((k) => k.name)).toEqual([
      '新機能',
      'バグ',
      '記載の修正',
      '調査',
      '整理',
    ]);
    expect(state.definitions.kinds[0]?.color).toBeUndefined();
    expect(state.definitions.priority).toEqual(current.priority);
    const after = fs.readFileSync(file, 'utf8');
    // 先頭のコメント（書式の説明）と priority の節は、そのまま残る
    expect(after.split('kinds:')[0]).toBe(before.split('kinds:')[0]);
    expect(after.slice(after.indexOf('priority:'))).toBe(
      before.slice(before.indexOf('priority:')),
    );
    expect((await service.definitions()).definitions).toEqual(
      state.definitions,
    );
  });

  it('画面から来た誤った定義は、書かずに、どこが誤りかを理由に入れて断る', async () => {
    const { home, service } = setup();
    const file = home.file('definitions.yaml');
    const before = fs.readFileSync(file, 'utf8');
    const read = await service.definitions();
    const current = read.definitions;
    await expect(
      service.saveDefinitions(
        {
          ...current,
          kinds: [{ ...current.kinds[0]!, icon: 'rocket' as never }],
        },
        read.version,
      ),
    ).rejects.toThrow(/kinds\[0\]\.icon/);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('画面が読んだあとに手で直されたファイルは、画面からの保存で上書きしない', async () => {
    const { home, service } = setup();
    const file = home.file('definitions.yaml');
    const read = await service.definitions();
    const edited = `${fs.readFileSync(file, 'utf8')}# 手で足した\n`;
    fs.writeFileSync(file, edited);
    await expect(
      service.saveDefinitions(read.definitions, read.version),
    ).rejects.toThrow('変わりました');
    expect(fs.readFileSync(file, 'utf8')).toBe(edited);
  });
});
