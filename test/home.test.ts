import { describe, expect, it } from 'vitest';
import {
  chatScrollTarget,
  createConsultPositions,
  followChat,
  agoLabel,
  answeredFor,
  isWaiting,
  needsOwner,
  localizeStages,
  stationName,
  repoName,
  stageNow,
  stageTrack,
} from '../src/renderer/home';
import { DEFAULT_ROUTES } from '../src/core/domain';
import type { Stage, Ticket } from '../src/shared/types';

it('同じ相談の面を作り直しても、読んでいる位置を保つ。別の相談と一覧から外れたものは先頭から', () => {
  const memory = createConsultPositions();
  const first = memory.forConsult('a', 'a@1');
  expect(first).toEqual({ top: 0, following: false });
  first.top = 6191;
  const other = memory.forConsult('b', 'b@2');
  other.following = true;
  memory.retain([{ id: 'a' }, { id: 'b' }]);
  const again = memory.forConsult('a', 'a@1');
  first.following = true;
  expect(again).toEqual({ top: 6191, following: false });
  expect(memory.forConsult('b', 'b@2').following).toBe(true);
  expect(memory.forConsult('a', 'a@3')).toEqual({ top: 0, following: false });
  memory.retain([{ id: 'a' }]);
  expect(memory.forConsult('b', 'b@2')).toEqual({ top: 0, following: false });
});

it('入力欄が広がっただけでは追従を止めず、上へ動いたら離れ、末尾まで戻るとまた追う', () => {
  expect(followChat({ following: true, top: 1265 }, 1265, 29)).toBe(true);
  expect(followChat({ following: true, top: 1265 }, 1294.5, 28.5)).toBe(true);
  expect(followChat({ following: true, top: 1294.5 }, 1100, 223)).toBe(false);
  expect(followChat({ following: false, top: 1100 }, 1200, 123)).toBe(false);
  expect(followChat({ following: false, top: 1200 }, 1322.5, 0.5)).toBe(true);
});

it('質問後は欄の高さが変わっても末尾を追い、読み返し中は確定時にも動かさない', () => {
  const asking = {
    newConsult: false,
    newEntry: false,
    busy: true,
    following: true,
  };
  expect(chatScrollTarget(asking)).toBe('bottom');
  expect(chatScrollTarget({ ...asking, following: false })).toBe('keep');
  expect(
    chatScrollTarget({ ...asking, following: false, newEntry: true }),
  ).toBe('keep');
  expect(
    chatScrollTarget({
      ...asking,
      following: false,
      newEntry: true,
      busy: false,
    }),
  ).toBe('bottom');
  expect(chatScrollTarget({ ...asking, newConsult: true, busy: false })).toBe(
    'consult',
  );
});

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

describe('stageTrack（7 つの段階の印）', () => {
  const track = (
    route: Stage[],
    stage: Stage,
    status: 'waiting' | 'running' | 'idle',
  ) => stageTrack(t(1, stage, { route }), status).map((s) => s.state);

  it('課題から共有までの 7 つ。完了は含めない', () => {
    expect(
      stageTrack(
        t(1, 'problem', { route: DEFAULT_ROUTES.feature }),
        'idle',
      ).map((s) => s.id),
    ).toEqual([
      'problem',
      'solutions',
      'selection',
      'spec',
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
      'done',
      'waiting',
      'upcoming',
      'upcoming',
    ]);
  });

  it('実行中のいまの段階は running', () => {
    expect(track(DEFAULT_ROUTES.feature, 'review', 'running')[5]).toBe(
      'running',
    );
  });

  it('判断待ちでも実行中でもない、いまの段階は current', () => {
    expect(track(DEFAULT_ROUTES.feature, 'review', 'idle')[5]).toBe('current');
  });

  it('種類が通らない段階は skipped（バグは解決策と選択、記載の修正は課題も、調査は実装とレビューも）', () => {
    expect(track(DEFAULT_ROUTES.bug, 'implementation', 'idle')).toEqual([
      'done',
      'skipped',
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
      'skipped',
      'waiting',
    ]);
  });

  it('終わったチケットは、通った段階がすべて済み', () => {
    expect(track(DEFAULT_ROUTES.bug, 'done', 'idle')).toEqual([
      'done',
      'skipped',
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

describe('isWaiting（本人の判断待ちか）', () => {
  const idle = { active: [], last: {} };
  it('返答待ちのラベルがあれば待っている', () => {
    expect(isWaiting(t(1, 'review', { needsHuman: true }), idle)).toBe(true);
  });

  it('答えを投稿済み（アプリを開き直したあとも）、実行中、順番待ちは、ラベルが残っていても待っていない', () => {
    expect(
      isWaiting(
        t(1, 'review', { needsHuman: true, answeredConsultation: 10 }),
        idle,
      ),
    ).toBe(false);
    for (const phase of ['running', 'queued'] as const)
      expect(
        isWaiting(t(1, 'review', { needsHuman: true }), {
          active: [{ ticket: 'me/app#1', phase }],
          last: {},
        }),
      ).toBe(false);
  });
});

describe('answeredFor（答えを投稿済みの相談か。いまの相談の id と突き合わせる）', () => {
  const answered = t(1, 'review', {
    needsHuman: true,
    answeredConsultation: 10,
  });

  it('一覧だけで（相談のコメントを読む前は）、id があれば答え済みとみなす', () => {
    expect(answeredFor(answered)).toBe(true);
    expect(answeredFor(t(1, 'review', { needsHuman: true }))).toBe(false);
  });

  it('いまの相談のコメント id が、答えた相談と同じなら答え済み。違えば、別の場所で出た相談なので答え済みにしない', () => {
    expect(answeredFor(answered, 10)).toBe(true);
    expect(answeredFor(answered, 11)).toBe(false);
  });

  it('答え済みでない相談は、id が分かっても答え済みにならない', () => {
    expect(answeredFor(t(1, 'review', { needsHuman: true }), 10)).toBe(false);
  });

  it('isWaiting も、相談の id が違えば待っているものとして数える', () => {
    const idle = { active: [], last: {} };
    expect(isWaiting(answered, idle, 10)).toBe(false);
    expect(isWaiting(answered, idle, 11)).toBe(true);
  });

  it('needsOwner は、答え済みかどうかを見ない（返答待ちで、動いていない、終わっていない）', () => {
    const idle = { active: [], last: {} };
    expect(needsOwner(answered, idle)).toBe(true);
    expect(
      needsOwner(answered, {
        active: [{ ticket: 'me/app#1', phase: 'queued' }],
        last: {},
      }),
    ).toBe(false);
    expect(needsOwner(t(1, 'done', { needsHuman: true }), idle)).toBe(false);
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

describe('stationName（段階の名前）', () => {
  it('調査だけ、課題を「調べる」、共有を「報告する」と言う。id は変えない', () => {
    expect(stationName('problem', 'investigation')).toBe('調べる');
    expect(stationName('report', 'investigation')).toBe('報告する');
    expect(stationName('implementation', 'investigation')).toBe('実装');
    expect(stationName('problem', 'bug')).toBe('課題');
    expect(stationName('problem')).toBe('課題');
  });
});
