import type { RunStatus } from '../shared/types';

/** CI の結果待ち（waiting_ci）のチケットを、アプリを開いているあいだ自動で続ける。判断は純粋な関数に切り出す */

export const CI_RETRY_MS = 2 * 60_000;
export const CI_GIVE_UP_MS = 30 * 60_000;
export const CI_WAIT_TEXT = 'CI の結果を待っています。終わったら自動で続けます';
export const CI_GIVE_UP_TEXT = 'CI が終わりません。確認してください';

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
  if (last !== 'waiting_ci') return { action: 'idle', watch: undefined };
  if (!watch) return { action: 'idle', watch: { since: now, lastRunAt: now } };
  if (now - watch.since >= CI_GIVE_UP_MS) return { action: 'give_up', watch };
  if (running || now - watch.lastRunAt < CI_RETRY_MS)
    return { action: 'idle', watch };
  return { action: 'run', watch: { ...watch, lastRunAt: now } };
}
