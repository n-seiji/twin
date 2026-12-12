import type { RunStatus } from '../shared/types';

/** CI の結果待ち（waiting_ci）と、マージできるかの判定待ち（waiting_mergeable）のチケットを、アプリを開いているあいだ自動で続ける。判断は純粋な関数に切り出す */

export const CI_RETRY_MS = 2 * 60_000;
export const CI_GIVE_UP_MS = 30 * 60_000;
export const CI_WAIT_TEXT = 'CI の結果を待っています。終わったら自動で続けます';
export const CI_GIVE_UP_TEXT = 'CI が終わりません。確認してください';
export const MERGEABLE_WAIT_TEXT =
  'マージできるかの判定を待っています。終わったら自動で続けます';
export const MERGEABLE_GIVE_UP_TEXT =
  'マージできるかの判定が終わりません。確認してください';

/** 待っているもの。続け方は同じで、画面の言い方だけが違う */
export type AutoWait = 'ci' | 'mergeable';

export const autoWaitOf = (last: RunStatus | undefined): AutoWait | undefined =>
  last === 'waiting_ci'
    ? 'ci'
    : last === 'waiting_mergeable'
      ? 'mergeable'
      : undefined;

export const AUTO_WAIT_TEXT: Record<
  AutoWait,
  { wait: string; giveUp: string; sentence: string; note: string }
> = {
  ci: {
    wait: CI_WAIT_TEXT,
    giveUp: CI_GIVE_UP_TEXT,
    sentence: 'CI の結果を待っています',
    note: 'CI の結果待ち',
  },
  mergeable: {
    wait: MERGEABLE_WAIT_TEXT,
    giveUp: MERGEABLE_GIVE_UP_TEXT,
    sentence: 'マージできるかの判定を待っています',
    note: 'マージできるかの判定待ち',
  },
};

/** since: 待ち始め（待ちが続くあいだ変えない）、lastRunAt: 直近の実行の終わり、または自動で動かした時刻 */
export interface CiWatch {
  since: number;
  lastRunAt: number;
}

export function ciWaitStep(args: {
  /** そのチケットの、直近に終わった実行の結果 */
  last: RunStatus | undefined;
  /** そのチケットが、いま動いている、または順番を待っている */
  running: boolean;
  watch?: CiWatch;
  now: number;
}): { action: 'idle' | 'run' | 'give_up'; watch: CiWatch | undefined } {
  const { last, running, watch, now } = args;
  if (!autoWaitOf(last)) return { action: 'idle', watch: undefined };
  if (!watch) return { action: 'idle', watch: { since: now, lastRunAt: now } };
  if (now - watch.since >= CI_GIVE_UP_MS) return { action: 'give_up', watch };
  if (running || now - watch.lastRunAt < CI_RETRY_MS)
    return { action: 'idle', watch };
  return { action: 'run', watch: { ...watch, lastRunAt: now } };
}
