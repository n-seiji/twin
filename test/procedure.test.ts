import { describe, expect, it } from 'vitest';
import { DEFAULT_ROUTES } from '../src/core/domain';
import type { RepoRoutes } from '../src/shared/repo-routes';
import { buildProcedure } from '../src/renderer/procedure';

const ok = (repo: string, routes = DEFAULT_ROUTES): RepoRoutes => ({
  repo,
  routes,
});
const stops = (line: { cells: { stage: string; stops: boolean }[] }) =>
  line.cells.filter((c) => c.stops).map((c) => c.stage);

describe('手順（repo ごとの、種類ごとの駅）', () => {
  it('既定の手順なら、4 つの種類が機能・バグ・記載の修正・調査の順に並び、駅は 7 つ', () => {
    const p = buildProcedure(['a/one'], [ok('a/one')]);
    expect(p.stations).toEqual([
      'problem',
      'solutions',
      'selection',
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
    // どの行も、駅の列は同じ（止まらない駅は stops: false で残る）
    expect(block.lines.every((l) => l.cells.length === 7)).toBe(true);
  });

  it('WORKFLOW.md で上書きした手順を、その repo の行にそのまま出す', () => {
    const custom = { ...DEFAULT_ROUTES, docs: ['report', 'done'] as never };
    const p = buildProcedure(
      ['a/one', 'a/two'],
      [ok('a/one', custom), ok('a/two')],
    );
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

  it('止まる最初と最後の駅に印が付く（線はその外へ引かない）', () => {
    const [block] = buildProcedure(['a/one'], [ok('a/one')]).repos;
    if (!block || !('lines' in block)) throw new Error('lines expected');
    const bug = block.lines[1]!.cells;
    expect(bug.filter((c) => c.first).map((c) => c.stage)).toEqual(['problem']);
    expect(bug.filter((c) => c.last).map((c) => c.stage)).toEqual(['done']);
  });

  it('通らない駅は、止まる駅のあいだにあるときだけ線が通る', () => {
    const [block] = buildProcedure(['a/one'], [ok('a/one')]).repos;
    if (!block || !('lines' in block)) throw new Error('lines expected');
    const through = (i: number) =>
      block.lines[i]!.cells.filter((c) => c.through).map((c) => c.stage);
    // 調査: 課題と共有のあいだの 4 駅。記載の修正: 先頭の 3 駅は手順の外なので線も無い
    expect(through(3)).toEqual([
      'solutions',
      'selection',
      'implementation',
      'review',
    ]);
    expect(through(2)).toEqual([]);
    expect(through(0)).toEqual([]);
  });

  it('読めなかった repo は、行の代わりに理由を持ち、ほかの repo は出る。駅の列は読めた repo の和', () => {
    const p = buildProcedure(
      ['a/one', 'a/two'],
      [
        { repo: 'a/one', error: 'YAML の形が不正です' },
        ok('a/two', { ...DEFAULT_ROUTES, feature: ['problem', 'done'] }),
      ],
    );
    expect(p.repos[0]).toMatchObject({
      repo: 'a/one',
      problem: expect.stringContaining('YAML の形が不正です'),
    });
    expect('lines' in p.repos[1]!).toBe(true);
    // 機能が 2 駅だけでも、バグ・記載の修正・調査の駅が列に残る
    expect(p.stations).toContain('implementation');
  });

  it('結果に無い repo も、読めなかったものとして出す（黙って消さない）', () => {
    const p = buildProcedure(['a/one', 'a/two'], [ok('a/one')]);
    expect(p.repos.map((r) => r.repo)).toEqual(['a/one', 'a/two']);
    expect('problem' in p.repos[1]!).toBe(true);
  });

  it('1 つも読めなければ駅の列は空', () => {
    const p = buildProcedure(['a/one'], [{ repo: 'a/one', error: 'x' }]);
    expect(p.stations).toEqual([]);
  });
});
