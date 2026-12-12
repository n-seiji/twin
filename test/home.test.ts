import { describe, expect, it } from 'vitest';
import {
  agoLabel,
  headlineDue,
  localizeStages,
  stationName,
  repoName,
  stageNow,
  stageTrack,
} from '../src/renderer/home';
import { DEFAULT_ROUTES } from '../src/core/domain';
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

describe('stageTrack（6 つの段階の印）', () => {
  const track = (
    route: Stage[],
    stage: Stage,
    status: 'waiting' | 'running' | 'idle',
  ) => stageTrack(t(1, stage, { route }), status).map((s) => s.state);

  it('課題から共有までの 6 つ。完了は含めない', () => {
    expect(
      stageTrack(
        t(1, 'problem', { route: DEFAULT_ROUTES.feature }),
        'idle',
      ).map((s) => s.id),
    ).toEqual([
      'problem',
      'solutions',
      'selection',
      'implementation',
      'review',
      'report',
    ]);
  });

  it('機能: 済み、いま（判断待ち）、これから', () => {
    expect(track(DEFAULT_ROUTES.feature, 'implementation', 'waiting')).toEqual([
      'done',
      'done',
      'done',
      'waiting',
      'upcoming',
      'upcoming',
    ]);
  });

  it('実行中のいまの段階は running', () => {
    expect(track(DEFAULT_ROUTES.feature, 'review', 'running')[4]).toBe(
      'running',
    );
  });

  it('判断待ちでも実行中でもない、いまの段階は current', () => {
    expect(track(DEFAULT_ROUTES.feature, 'review', 'idle')[4]).toBe('current');
  });

  it('種類が通らない段階は skipped（バグは解決策と選択、記載の修正は課題も、調査は実装とレビューも）', () => {
    expect(track(DEFAULT_ROUTES.bug, 'implementation', 'idle')).toEqual([
      'done',
      'skipped',
      'skipped',
      'current',
      'upcoming',
      'upcoming',
    ]);
    expect(track(DEFAULT_ROUTES.docs, 'implementation', 'idle')).toEqual([
      'skipped',
      'skipped',
      'skipped',
      'current',
      'upcoming',
      'upcoming',
    ]);
    expect(track(DEFAULT_ROUTES.investigation, 'report', 'waiting')).toEqual([
      'done',
      'skipped',
      'skipped',
      'skipped',
      'skipped',
      'waiting',
    ]);
  });

  it('終わったチケットは、通った段階がすべて済み', () => {
    expect(track(DEFAULT_ROUTES.bug, 'done', 'idle')).toEqual([
      'done',
      'skipped',
      'skipped',
      'done',
      'done',
      'done',
    ]);
  });

  it('手順に無い段階にいるときは、その段階をいまにして、省いたものとは見せない', () => {
    expect(track(DEFAULT_ROUTES.docs, 'solutions', 'waiting')).toEqual([
      'skipped',
      'waiting',
      'skipped',
      'upcoming',
      'upcoming',
      'upcoming',
    ]);
  });
});

describe('stageNow（いまの段階の名前）', () => {
  it('段階の呼び名。調査だけは、調べる・報告する', () => {
    expect(stageNow(t(1, 'implementation'))).toBe('実装');
    expect(stageNow(t(1, 'problem', { kind: 'investigation' }))).toBe('調べる');
    expect(stageNow(t(1, 'report', { kind: 'investigation' }))).toBe(
      '報告する',
    );
    expect(stageNow(t(1, 'problem', { kind: 'bug' }))).toBe('課題');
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

describe('stationName（駅の名前）', () => {
  it('調査だけ、課題を「調べる」、共有を「報告する」と言う。id は変えない', () => {
    expect(stationName('problem', 'investigation')).toBe('調べる');
    expect(stationName('report', 'investigation')).toBe('報告する');
    expect(stationName('implementation', 'investigation')).toBe('実装');
    expect(stationName('problem', 'bug')).toBe('課題');
    expect(stationName('problem')).toBe('課題');
  });
});

describe('headlineDue', () => {
  const now = 1_000_000;
  const waiting = t(1, 'problem', { needsHuman: true });
  it('閉じた Issue と完了したものは、要判断のラベルが残っていても読まない', () => {
    expect(
      headlineDue({ ...waiting, state: 'closed' }, undefined, undefined, now),
    ).toBe(false);
    expect(
      headlineDue({ ...waiting, stage: 'done' }, undefined, undefined, now),
    ).toBe(false);
  });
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
