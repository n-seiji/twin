import { describe, expect, it } from 'vitest';
import {
  agoLabel,
  headlineDue,
  homeBoard,
  localizeStages,
  stationName,
  repoHue,
  repoName,
  stageNow,
  stageTrack,
} from '../src/renderer/home';
import { DEFAULT_ROUTES } from '../src/core/domain';
import type { Stage, Ticket, TicketAsk } from '../src/shared/types';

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

const numbers = (ts: Ticket[]) => ts.map((x) => x.number);
const noAsk = () => undefined;
const waiting = (n: number, over: Partial<Ticket> = {}) =>
  t(n, 'review', { needsHuman: true, ...over });

describe('homeBoard', () => {
  it('判断待ちは相談の種類ごとにまとめ、マージ、許可、進められない、の順に並べる。空の組は出さない', () => {
    const reasons: Record<string, string> = {
      'me/app#1': 'agent',
      'me/app#2': 'merge',
      'me/app#3': 'external_send',
      'me/app#4': 'merge_head',
    };
    const ask = (x: Ticket): TicketAsk => ({
      headline: `h${x.number}`,
      reason: reasons[x.id],
    });
    const b = homeBoard(
      [waiting(1), waiting(2), waiting(3), waiting(4)],
      undefined,
      ask,
    );
    expect(
      b.yours.map((g) => [g.group, g.rows.map((r) => r.ticket.number)]),
    ).toEqual([
      ['merge', [2, 4]],
      ['permission', [3]],
      ['stuck', [1]],
    ]);
    const only = homeBoard([waiting(1)], undefined, ask);
    expect(only.yours.map((g) => g.group)).toEqual(['stuck']);
  });

  it('相談がまだ読めていないものは、進められないに入る', () => {
    const b = homeBoard([waiting(1)], undefined, noAsk);
    expect(b.yours.map((g) => g.group)).toEqual(['stuck']);
  });

  it('組の中は待たせている時間が長い（更新が古い）順', () => {
    const b = homeBoard(
      [
        waiting(1, { updatedAt: '2026-12-03T00:00:00Z' }),
        waiting(2, { updatedAt: '2026-12-01T00:00:00Z' }),
        waiting(3, { updatedAt: '2026-12-02T00:00:00Z' }),
      ],
      undefined,
      noAsk,
    );
    expect(b.yours[0]!.rows.map((r) => r.ticket.number)).toEqual([2, 3, 1]);
  });

  it('見出しとおすすめは相談から取り、見出しが無ければチケットの題にする', () => {
    const asks: Record<string, TicketAsk> = {
      'me/app#1': {
        headline: 'PR #19 をマージしてよいか',
        recommended: 'マージする',
        reason: 'merge',
      },
      'me/app#2': { headline: '' },
    };
    const b = homeBoard(
      [waiting(1), waiting(2), waiting(3)],
      undefined,
      (x) => asks[x.id],
    );
    const rows = b.yours.flatMap((g) => g.rows);
    expect(
      rows.map((r) => [r.ticket.number, r.headline, r.recommended]),
    ).toEqual([
      [1, 'PR #19 をマージしてよいか', 'マージする'],
      [2, 't2', undefined],
      [3, 't3', undefined],
    ]);
  });

  it('実行中のチケットは、判断待ちのラベルが残っていても、動いているものに入る', () => {
    const b = homeBoard([waiting(1)], 'me/app#1', noAsk);
    expect(b.yours).toEqual([]);
    expect(numbers(b.running)).toEqual([1]);
  });

  it('実行中でも判断待ちでもない、終わっていないチケットは、止まっているものに入る', () => {
    const b = homeBoard(
      [t(1, 'problem'), t(2, 'implementation'), t(3, 'done')],
      undefined,
      noAsk,
    );
    expect(numbers(b.stopped).sort()).toEqual([1, 2]);
    expect(b.running).toEqual([]);
  });

  it('終わったものは、新しい順にすべて出す（件数の上限は無い）', () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      t(i + 1, 'done', {
        updatedAt: new Date(Date.UTC(2026, 11, i + 1)).toISOString(),
      }),
    );
    const b = homeBoard(many, undefined, noAsk);
    expect(b.done).toHaveLength(12);
    expect(numbers(b.done).slice(0, 3)).toEqual([12, 11, 10]);
  });

  it('closed のチケットも終わったものに入る', () => {
    const b = homeBoard(
      [t(1, 'review', { state: 'closed' })],
      undefined,
      noAsk,
    );
    expect(numbers(b.done)).toEqual([1]);
  });

  it('動いているものと止まっているものは更新が新しい順', () => {
    const at = (n: number, updatedAt: string) => t(n, 'problem', { updatedAt });
    const b = homeBoard(
      [
        at(1, '2026-12-01T00:00:00Z'),
        at(2, '2026-12-03T00:00:00Z'),
        at(3, '2026-12-02T00:00:00Z'),
      ],
      undefined,
      noAsk,
    );
    expect(numbers(b.stopped)).toEqual([2, 3, 1]);
  });

  it('見出しの数: あなたの番はすべての組の合計、実行中、完了', () => {
    const b = homeBoard(
      [
        waiting(1),
        waiting(2),
        waiting(3, { updatedAt: '2026-12-02T00:00:00Z' }),
        t(4, 'implementation'),
        t(5, 'implementation'),
        t(6, 'done'),
        t(7, 'done'),
        t(8, 'done'),
      ],
      'me/app#5',
      (x) => ({ headline: 'h', reason: x.number === 1 ? 'merge' : 'agent' }),
    );
    expect(b.counts).toEqual({ yours: 3, running: 1, done: 3 });
  });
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

describe('組の見出し', () => {
  it('homeBoard が組の見出しも返す', () => {
    const b = homeBoard([waiting(1)], undefined, () => ({
      headline: 'h',
      reason: 'merge',
    }));
    expect(b.yours.map((g) => [g.group, g.title])).toEqual([
      ['merge', 'マージの確認'],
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
