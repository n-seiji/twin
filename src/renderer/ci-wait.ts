import type { RunStatus } from '../shared/types';
import { errorText } from './dom';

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

/** since: 待ち始め（再開できなかった時間だけ後ろにずらす）、lastRunAt: 直近の実行の終わり、または自動で動かした時刻 */
export interface CiWatch {
  since: number;
  lastRunAt: number;
  failure?: { since: number; reason: string };
  stopped?: boolean;
}

export function ciWaitStep(args: {
  /** そのチケットの、直近に終わった実行の結果 */
  last: RunStatus | undefined;
  /** そのチケットが、いま動いている、または順番を待っている */
  running: boolean;
  watch?: CiWatch;
  now?: number;
}): { action: 'idle' | 'run' | 'give_up'; watch: CiWatch | undefined } {
  // Mac がスリープしている間は進まない時計で、待ち時間と再試行の間隔をそろえる。
  const { last, running, watch, now = performance.now() } = args;
  if (!autoWaitOf(last)) return { action: 'idle', watch: undefined };
  if (!watch) return { action: 'idle', watch: { since: now, lastRunAt: now } };
  if (watch.stopped) return { action: 'give_up', watch };
  if (watch.failure) {
    const elapsed = now - watch.lastRunAt;
    const resumed = { since: watch.since + elapsed, lastRunAt: now };
    if (running) return { action: 'idle', watch: resumed };
    if (now - watch.failure.since >= CI_GIVE_UP_MS)
      return { action: 'give_up', watch: { ...watch, stopped: true } };
    if (elapsed < CI_RETRY_MS) return { action: 'idle', watch };
    return { action: 'run', watch: { ...resumed, failure: watch.failure } };
  }
  if (now - watch.since >= CI_GIVE_UP_MS)
    return { action: 'give_up', watch: { ...watch, stopped: true } };
  if (running) return { action: 'idle', watch: { ...watch } };
  if (now - watch.lastRunAt < CI_RETRY_MS) return { action: 'idle', watch };
  return { action: 'run', watch: { ...watch, lastRunAt: now } };
}

export async function attemptCiStart(
  watches: ReadonlyMap<string, CiWatch>,
  ticket: string,
  run: () => Promise<unknown>,
  notify: (reason: string) => void,
): Promise<void> {
  const watch = watches.get(ticket);
  if (!watch || watch.stopped) return;
  try {
    await run();
  } catch (error) {
    if (watches.get(ticket) !== watch) return;
    const reason = errorText(error);
    if (reason !== `${ticket} はすでに実行中か、順番を待っています`) {
      const previous = watch.failure;
      watch.failure = { since: previous?.since ?? watch.lastRunAt, reason };
      if (reason !== previous?.reason) notify(reason);
      return;
    }
  }
  delete watch.failure;
}
