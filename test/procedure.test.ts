import { describe, expect, it } from 'vitest';
import { DEFAULT_ROUTES } from '../src/core/domain';
import type { RepoRoutes } from '../src/shared/repo-routes';
import { STOPPED_OPERATIONS, NOT_ASKED_HERE } from '../src/renderer/autonomy';
import { buildProcedure, buildStopped } from '../src/renderer/procedure';

const ok = (repo: string, routes = DEFAULT_ROUTES): RepoRoutes => ({
  repo,
  routes,
});
const stops = (line: { cells: { stage: string; stops: boolean }[] }) =>
  line.cells.filter((c) => c.stops).map((c) => c.stage);

describe('手順（repo ごとの、種類ごとの段階）', () => {
  it('既定の手順なら、4 つの種類が機能・バグ・記載の修正・調査の順に並び、段階は 8 つ', () => {
    const p = buildProcedure([ok('a/one')]);
    expect(p.stations).toEqual([
      'problem',
      'solutions',
      'selection',
      'spec',
      'implementation',
      'review',
      'report',
      'done',
    ]);
    const [block] = p.repos;
    if (!block || !('lines' in block)) throw new Error('lines expected');
    expect(block.lines.map((l) => l.name)).toEqual([
      '機能',
      'バグ',
      '記載の修正',
      '調査',
    ]);
    expect(stops(block.lines[3]!)).toEqual(['problem', 'report', 'done']);
    // どの行も、段階の列は同じ（止まらない段階は stops: false で残る）
    expect(block.lines.every((l) => l.cells.length === 8)).toBe(true);
  });

  it('WORKFLOW.md で上書きした手順を、その repo の行にそのまま出す', () => {
    const custom = { ...DEFAULT_ROUTES, docs: ['report', 'done'] as never };
    const p = buildProcedure([ok('a/one', custom), ok('a/two')]);
    const [one, two] = p.repos;
    if (!one || !('lines' in one) || !two || !('lines' in two))
      throw new Error('lines expected');
    expect(stops(one.lines[2]!)).toEqual(['report', 'done']);
    expect(stops(two.lines[2]!)).toEqual([
      'implementation',
      'review',
      'report',
      'done',
    ]);
  });

  it('止まる最初と最後の段階に印が付く（線はその外へ引かない）', () => {
    const [block] = buildProcedure([ok('a/one')]).repos;
    if (!block || !('lines' in block)) throw new Error('lines expected');
    const bug = block.lines[1]!.cells;
    expect(bug.filter((c) => c.first).map((c) => c.stage)).toEqual(['problem']);
    expect(bug.filter((c) => c.last).map((c) => c.stage)).toEqual(['done']);
  });

  it('通らない段階は、止まる段階のあいだにあるときだけ線が通る', () => {
    const [block] = buildProcedure([ok('a/one')]).repos;
    if (!block || !('lines' in block)) throw new Error('lines expected');
    const through = (i: number) =>
      block.lines[i]!.cells.filter((c) => c.through).map((c) => c.stage);
    // 調査: 課題と共有のあいだの 4 段階。記載の修正: 先頭の 3 段階は手順の外なので線も無い
    expect(through(3)).toEqual([
      'solutions',
      'selection',
      'spec',
      'implementation',
      'review',
    ]);
    expect(through(2)).toEqual([]);
    expect(through(0)).toEqual([]);
  });

  it('読めなかった repo は、行の代わりに理由を持ち、ほかの repo は出る。段階の列は読めた repo の和', () => {
    const p = buildProcedure([
      { repo: 'a/one', error: 'YAML の形が不正です' },
      ok('a/two', { ...DEFAULT_ROUTES, feature: ['problem', 'done'] }),
    ]);
    expect(p.repos[0]).toMatchObject({
      repo: 'a/one',
      problem: expect.stringContaining('YAML の形が不正です'),
    });
    expect('lines' in p.repos[1]!).toBe(true);
    // 機能が 2 段階だけでも、バグ・記載の修正・調査の段階が列に残る
    expect(p.stations).toContain('implementation');
  });

  it('1 つも読めなければ段階の列は空', () => {
    const p = buildProcedure([{ repo: 'a/one', error: 'x' }]);
    expect(p.stations).toEqual([]);
  });
});

describe('WORKFLOW.md の手順が決まりに合わないとき', () => {
  it('どの種類の上書きを、なぜ使わなかったかを、repo につき 1 行で言う', () => {
    const [block] = buildProcedure([
      {
        ...ok('a/one'),
        ignoredRoutes: [
          {
            kind: 'docs',
            reason: 'implementation を含む手順には review も要ります',
          },
          { kind: 'bug', reason: '手順は done で終わります' },
        ],
      },
    ]).repos;
    if (!block || !('lines' in block)) throw new Error('lines expected');
    expect(block.ignored).toContain(
      '「記載の修正」の手順は、決まりに合わないので使っていません',
    );
    expect(block.ignored).toContain(
      'implementation を含む手順には review も要ります',
    );
    expect(block.ignored).toContain('「バグ」の手順');
    expect(block.ignored).not.toContain('\n');
  });

  it('無視したものが無ければ、何も言わない', () => {
    const [block] = buildProcedure([ok('a/one')]).repos;
    expect(block && 'ignored' in block).toBe(false);
  });
});

describe('止める操作（repo ごと）', () => {
  const kinds = STOPPED_OPERATIONS.map((o) => o.reason);

  it('escalation.always にある種類は聞く。外した種類は、聞かないと分かる', () => {
    const [r] = buildStopped([
      {
        ...ok('a/one'),
        escalationAlways: kinds.filter(
          (k) => k !== 'deploy' && k !== 'payment',
        ),
      },
    ]);
    if (!r || !('ops' in r)) throw new Error('ops expected');
    expect(r.ops.filter((o) => !o.asks).map((o) => o.reason)).toEqual([
      'deploy',
      'payment',
    ]);
    expect(r.ops.map((o) => o.reason)).toEqual(kinds);
    expect(NOT_ASKED_HERE).toBe('このリポジトリでは聞きません');
  });

  it('読めなかった repo は、理由を持つ（聞くとも聞かないとも言わない）', () => {
    const [r] = buildStopped([{ repo: 'a/one', error: 'HTTP 500' }]);
    expect(r).toMatchObject({ problem: expect.stringContaining('HTTP 500') });
  });
});
