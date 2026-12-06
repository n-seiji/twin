import { describe, expect, it } from 'vitest';
import {
  agoLabel,
  boardColumns,
  cardStatusLine,
  groupByRepo,
  headlineDue,
  localizeStages,
  routeSteps,
  repoHue,
  repoName,
} from '../src/renderer/board';
import type { Stage, Ticket } from '../src/shared/types';

const t = (n: number, stage: Stage, over: Partial<Ticket> = {}): Ticket => ({
  id: `me/app#${n}`,
  repo: 'me/app',
  number: n,
  title: `t${n}`,
  body: '',
  url: '',
  state: 'open',
  labels: [],
  stage,
  route: ['problem', 'done'],
  needsHuman: false,
  updatedAt: '2026-12-01T00:00:00Z',
  ...over,
});

const ids = (c: { tickets: Ticket[] }) => c.tickets.map((x) => x.number);

describe('boardColumns', () => {
  it('ステージと判断待ちで 5 列に分ける', () => {
    const cols = boardColumns(
      [
        t(1, 'problem'),
        t(2, 'solutions'),
        t(3, 'selection'),
        t(4, 'implementation'),
        t(5, 'review'),
        t(6, 'report'),
        t(7, 'done'),
        t(8, 'selection', { needsHuman: true }),
      ],
      undefined,
    );
    expect(cols.map((c) => c.id)).toEqual([
      'yours',
      'thinking',
      'implementing',
      'reviewing',
      'done',
    ]);
    expect(cols.map(ids)).toEqual([[8], [1, 2, 3], [4], [5, 6], [7]]);
  });

  it('実行中のチケットは、判断待ちのラベルが残っていても「あなたの番」に入れない', () => {
    const cols = boardColumns(
      [t(1, 'implementation', { needsHuman: true })],
      'me/app#1',
    );
    expect(cols.map(ids)).toEqual([[], [], [1], [], []]);
  });
});

describe('agoLabel', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const ago = (ms: number) => agoLabel(new Date(now - ms).toISOString(), now);
  it('分・時間・日で言う', () => {
    expect(ago(20_000)).toBe('たった今');
    expect(ago(12 * 60_000)).toBe('12 分前');
    expect(ago(3 * 3_600_000)).toBe('3 時間前');
    expect(ago(2 * 86_400_000)).toBe('2 日前');
  });
  it('未来の時刻（時計のずれ）は「たった今」', () => {
    expect(agoLabel(new Date(now + 60_000).toISOString(), now)).toBe(
      'たった今',
    );
  });
});

describe('repo の表示', () => {
  it('色は repo 名から決まり、0〜359 の色相になる', () => {
    expect(repoHue('me/app')).toBe(repoHue('me/app'));
    expect(repoHue('me/app')).not.toBe(repoHue('me/api'));
    expect(repoHue('me/app')).toBeGreaterThanOrEqual(0);
    expect(repoHue('me/app')).toBeLessThan(360);
  });
  it('見出しは owner を除いた名前', () => {
    expect(repoName('me/app')).toBe('app');
  });
});

describe('localizeStages', () => {
  it('実行の記録の英語のステージ名を、画面の言い方にする', () => {
    expect(localizeStages('problem を進めます')).toBe('課題 を進めます');
    expect(localizeStages('implementation に進みました')).toBe(
      '実装 に進みました',
    );
    expect(localizeStages('レビューの指摘を受けて solutions に戻ります')).toBe(
      'レビューの指摘を受けて 解決策 に戻ります',
    );
  });

  it('別の単語の一部は変えない', () => {
    expect(localizeStages('reviewer が problems を読む')).toBe(
      'reviewer が problems を読む',
    );
  });
});

describe('routeSteps（ステージバー）', () => {
  it('手順のステージだけを出し、いまと済んだ分に印を付ける', () => {
    expect(
      routeSteps(['implementation', 'review', 'report', 'done'], 'review'),
    ).toEqual([
      { id: 'implementation', label: '実装', state: 'past' },
      { id: 'review', label: 'レビュー', state: 'current' },
      { id: 'report', label: '共有', state: '' },
      { id: 'done', label: '完了', state: '' },
    ]);
  });

  it('手順に無いステージにいるときは、順序で前のものだけ済みにする', () => {
    expect(
      routeSteps(['implementation', 'review', 'report', 'done'], 'problem').map(
        (s) => s.state,
      ),
    ).toEqual(['', '', '', '']);
    expect(
      routeSteps(['problem', 'implementation', 'done'], 'solutions').map(
        (s) => s.state,
      ),
    ).toEqual(['past', '', '']);
  });
});

describe('groupByRepo', () => {
  it('repo ごとに、最初に出た順にまとめ、完了したものは別にする', () => {
    const groups = groupByRepo([
      t(1, 'problem'),
      t(2, 'done'),
      t(3, 'review', { repo: 'me/other', id: 'me/other#3' }),
      t(4, 'implementation'),
      t(5, 'done', { repo: 'me/other', id: 'me/other#5' }),
    ]);
    expect(groups.map((g) => g.repo)).toEqual(['me/app', 'me/other']);
    expect(groups[0]?.active.map((x) => x.number)).toEqual([1, 4]);
    expect(groups[0]?.done.map((x) => x.number)).toEqual([2]);
    expect(groups[1]?.active.map((x) => x.number)).toEqual([3]);
    expect(groups[1]?.done.map((x) => x.number)).toEqual([5]);
  });

  it('閉じた Issue も完了に入れる', () => {
    const [g] = groupByRepo([t(1, 'review', { state: 'closed' })]);
    expect(g?.done).toHaveLength(1);
    expect(g?.active).toHaveLength(0);
  });
});

describe('あなたの番の並び', () => {
  it('待たせている時間が長い（更新が古い）順', () => {
    const cols = boardColumns(
      [
        t(1, 'selection', {
          needsHuman: true,
          updatedAt: '2026-12-03T00:00:00Z',
        }),
        t(2, 'review', { needsHuman: true, updatedAt: '2026-12-01T00:00:00Z' }),
        t(3, 'review', { needsHuman: true, updatedAt: '2026-12-02T00:00:00Z' }),
      ],
      undefined,
    );
    expect(ids(cols[0]!)).toEqual([2, 3, 1]);
  });
});

describe('cardStatusLine', () => {
  it('判断待ちは「<種類> · <段階>で停止」、それ以外は「<種類> · <段階>」', () => {
    expect(
      cardStatusLine(t(1, 'review', { kind: 'investigation' }), true),
    ).toBe('調査 · レビューで停止');
    expect(cardStatusLine(t(1, 'implementation', { kind: 'bug' }), false)).toBe(
      'バグ · 実装',
    );
  });
  it('種類が未判定なら種類を省く', () => {
    expect(cardStatusLine(t(1, 'problem'), true)).toBe('課題で停止');
    expect(cardStatusLine(t(1, 'problem'), false)).toBe('課題');
  });
});

describe('cardStatusLine（CI 待ち）', () => {
  it('CI の結果待ちは、判断待ちの言い方にせず、CI を待っていると言う', () => {
    const line = cardStatusLine(t(1, 'report', { kind: 'bug' }), false, true);
    expect(line).toBe('バグ · 共有 · CI の結果待ち');
    expect(line).not.toContain('停止');
  });
});

describe('調査のステージバーの呼び名', () => {
  it('調査だけ、課題を「調べる」、共有を「報告する」と表示する。id は変えない', () => {
    expect(
      routeSteps(['problem', 'report', 'done'], 'problem', 'investigation'),
    ).toEqual([
      { id: 'problem', label: '調べる', state: 'current' },
      { id: 'report', label: '報告する', state: '' },
      { id: 'done', label: '完了', state: '' },
    ]);
    expect(
      routeSteps(['problem', 'report', 'done'], 'problem', 'bug')[0]?.label,
    ).toBe('課題');
  });
});

describe('headlineDue', () => {
  const now = 1_000_000;
  const waiting = t(1, 'problem', { needsHuman: true });
  it('判断待ちで、まだ読んでいなければ読む', () => {
    expect(headlineDue(waiting, undefined, undefined, now)).toBe(true);
    expect(headlineDue(t(2, 'problem'), undefined, undefined, now)).toBe(false);
  });
  it('同じ更新日時のものは読み直さない', () => {
    expect(headlineDue(waiting, waiting.updatedAt, undefined, now)).toBe(false);
    expect(headlineDue(waiting, 'older', undefined, now)).toBe(true);
  });
  it('読めなかったら 5 分は試さず、過ぎたらまた試す', () => {
    expect(headlineDue(waiting, undefined, now - 4 * 60_000, now)).toBe(false);
    expect(headlineDue(waiting, undefined, now - 5 * 60_000, now)).toBe(true);
  });
});
