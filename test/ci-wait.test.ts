import { describe, expect, it, vi } from 'vitest';
import {
  CI_GIVE_UP_MS,
  CI_GIVE_UP_TEXT,
  CI_RETRY_MS,
  CI_WAIT_TEXT,
  MERGEABLE_GIVE_UP_TEXT,
  MERGEABLE_WAIT_TEXT,
  autoWaitOf,
  ciWaitStep,
  attemptCiStart,
  type CiWatch,
} from '../src/renderer/ci-wait';

const T0 = 1_000_000;
const waiting = 'waiting_ci' as const;

describe('ciWaitStep（CI 待ちを、アプリを開いているあいだ自動で続ける）', () => {
  it('CI 待ちで終わった直後は、まだ動かさず、待ちの記録を作る', () => {
    const r = ciWaitStep({ last: waiting, running: false, now: T0 });
    expect(r.action).toBe('idle');
    expect(r.watch).toEqual({ since: T0, lastRunAt: T0 });
  });

  it('前の実行から 2 分たつまでは動かさず、たったら動かす', () => {
    const watch = { since: T0, lastRunAt: T0 };
    expect(
      ciWaitStep({
        last: waiting,
        running: false,
        watch,
        now: T0 + CI_RETRY_MS - 1,
      }).action,
    ).toBe('idle');
    const r = ciWaitStep({
      last: waiting,
      running: false,
      watch,
      now: T0 + CI_RETRY_MS,
    });
    expect(r.action).toBe('run');
    expect(r.watch).toEqual({ since: T0, lastRunAt: T0 + CI_RETRY_MS });
  });

  it('そのチケット自身が動いている、または順番待ちの間は動かさない', () => {
    expect(
      ciWaitStep({
        last: waiting,
        running: true,
        watch: { since: T0, lastRunAt: T0 },
        now: T0 + CI_RETRY_MS * 3,
      }).action,
    ).toBe('idle');
  });

  it('待ち始めから 30 分たったら、動かさず、あきらめる', () => {
    const r = ciWaitStep({
      last: waiting,
      running: false,
      watch: { since: T0, lastRunAt: T0 + CI_GIVE_UP_MS - 1000 },
      now: T0 + CI_GIVE_UP_MS,
    });
    expect(r.action).toBe('give_up');
  });

  it.each(['waiting_ci', 'waiting_mergeable'] as const)(
    '%s の再開に失敗した間だけを除き、復旧前の待ち時間は保つ',
    async (last) => {
      const failedAt = T0 + CI_GIVE_UP_MS - CI_RETRY_MS;
      const watch = {
        since: T0,
        lastRunAt: failedAt,
        failure: { since: failedAt, reason: '設定' },
      };
      const step = (now: number) =>
        ciWaitStep({ last, running: false, watch, now });
      expect(step(failedAt + CI_RETRY_MS - 1).action).toBe('idle');
      const recoveredAt = failedAt + CI_GIVE_UP_MS - 1;
      const retry = step(recoveredAt);
      expect(retry.action).toBe('run');
      const watches = new Map([['id', retry.watch!]]);
      await attemptCiStart(watches, 'id', async () => {}, vi.fn());
      const after = (elapsed: number) =>
        ciWaitStep({
          last,
          running: false,
          watch: retry.watch,
          now: recoveredAt + elapsed,
        });
      expect(after(CI_RETRY_MS - 1).action).toBe('idle');
      expect(after(CI_RETRY_MS).action).toBe('give_up');
    },
  );
  it('開始できない間は同じ理由を繰り返さず、最初の拒否から30分で止まる', async () => {
    const watches = new Map<string, CiWatch>();
    const notify = vi.fn();
    const starts: number[] = [];
    for (let minute = 0; minute <= 240; minute++) {
      const step = ciWaitStep({
        last: waiting,
        running: false,
        watch: watches.get('id'),
        now: minute * 60000,
      });
      watches.set('id', step.watch!);
      if (step.action === 'run') {
        starts.push(minute);
        await attemptCiStart(
          watches,
          'id',
          async () => {
            throw new Error(minute < 10 ? '設定' : '対象外');
          },
          notify,
        );
      }
      if (minute >= 32) {
        expect(step.action).toBe('give_up');
        expect(step.watch?.failure?.reason).toBe('対象外');
      }
    }
    expect(starts).toEqual(Array.from({ length: 15 }, (_, i) => 2 * (i + 1)));
    expect(notify.mock.calls).toEqual([['設定'], ['対象外']]);
  });

  it.each(['手動再開', '期限切れ'])(
    '%s の後に古い拒否が届いても今の待ちと表示を変えない',
    async (why) => {
      const old = { since: 0, lastRunAt: CI_GIVE_UP_MS - CI_RETRY_MS };
      const watches = new Map<string, CiWatch>([['id', old]]);
      const notify = vi.fn();
      const delayed = attemptCiStart(
        watches,
        'id',
        async () => {
          throw new Error('古い拒否');
        },
        notify,
      );
      const next = ciWaitStep({
        last: waiting,
        running: false,
        watch: why === '期限切れ' ? old : undefined,
        now: CI_GIVE_UP_MS,
      });
      watches.set('id', next.watch!);
      await delayed;
      expect(notify).not.toHaveBeenCalled();
      expect(next.watch?.failure).toBeUndefined();
      expect(
        ciWaitStep({
          last: waiting,
          running: false,
          watch: next.watch,
          now: CI_GIVE_UP_MS + 60000,
        }).action,
      ).toBe(next.action);
    },
  );

  it('すでに実行中か順番待ちなら開始失敗に数えない', async () => {
    const watch: CiWatch = { since: 0, lastRunAt: CI_GIVE_UP_MS - CI_RETRY_MS };
    const notify = vi.fn();
    await attemptCiStart(
      new Map([['id', watch]]),
      'id',
      async () => {
        throw new Error('id はすでに実行中か、順番を待っています');
      },
      notify,
    );
    expect(notify).not.toHaveBeenCalled();
    expect(
      ciWaitStep({ last: waiting, running: false, watch, now: CI_GIVE_UP_MS })
        .action,
    ).toBe('give_up');
  });

  it('壁時計だけが進んでも期限を使い切らない', () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(T0);
    const wall = vi.spyOn(Date, 'now').mockReturnValue(T0);
    try {
      const first = ciWaitStep({ last: waiting, running: false });
      wall.mockReturnValue(T0 + CI_GIVE_UP_MS);
      clock.mockReturnValue(T0 + CI_RETRY_MS - 1);
      expect(
        ciWaitStep({ last: waiting, running: false, watch: first.watch })
          .action,
      ).toBe('idle');
      clock.mockReturnValue(T0 + CI_RETRY_MS);
      expect(
        ciWaitStep({ last: waiting, running: false, watch: first.watch })
          .action,
      ).toBe('run');
    } finally {
      clock.mockRestore();
      wall.mockRestore();
    }
  });
  it('CI 待ちでなくなったら、待ちの記録を消す', () => {
    const r = ciWaitStep({
      last: 'done',
      running: false,
      watch: { since: T0, lastRunAt: T0 },
      now: T0 + 10,
    });
    expect(r).toEqual({ action: 'idle', watch: undefined });
  });

  it('マージできるかの判定待ちも、CI 待ちと同じに自動で続ける（待ちの理由だけが違う）', () => {
    expect(autoWaitOf('waiting_ci')).toBe('ci');
    expect(autoWaitOf('waiting_mergeable')).toBe('mergeable');
    expect(autoWaitOf('escalated')).toBeUndefined();
    const watch = { since: T0, lastRunAt: T0 };
    expect(
      ciWaitStep({
        last: 'waiting_mergeable',
        running: false,
        watch,
        now: T0 + CI_RETRY_MS,
      }).action,
    ).toBe('run');
  });

  it('言い方', () => {
    expect(MERGEABLE_WAIT_TEXT).toBe(
      'マージできるかの判定を待っています。終わったら自動で続けます',
    );
    expect(MERGEABLE_GIVE_UP_TEXT).toBe(
      'マージできるかの判定が終わりません。確認してください',
    );
    expect(CI_WAIT_TEXT).toBe(
      'CI の結果を待っています。終わったら自動で続けます',
    );
    expect(CI_GIVE_UP_TEXT).toBe('CI が終わりません。確認してください');
  });
});
