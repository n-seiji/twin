import { describe, expect, it } from 'vitest';
import {
  CI_GIVE_UP_MS,
  CI_GIVE_UP_TEXT,
  CI_RETRY_MS,
  CI_WAIT_TEXT,
  MERGEABLE_GIVE_UP_TEXT,
  MERGEABLE_WAIT_TEXT,
  autoWaitOf,
  ciWaitStep,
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
