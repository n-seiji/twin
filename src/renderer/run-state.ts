import type { RunState } from '../shared/types';

/** 実行の状態の読み方。「動いている」「順番待ち」「どちらでもない」を、画面のあちこちで同じ意味に読むための 1 か所 */

export const NO_RUNS: RunState = { active: [], last: {} };

/** 順番待ちの行に、動いている行の「いま何をしているか」の代わりに出す文 */
export const QUEUED_TEXT = '順番を待っています';

export type Phase = RunState['active'][number]['phase'];

export const phaseOf = (s: RunState, ticket: string): Phase | undefined =>
  s.active.find((a) => a.ticket === ticket)?.phase;

/** 動いているか、順番を待っている（このチケットは、いま新しく始められない） */
export const isActive = (s: RunState, ticket: string): boolean =>
  phaseOf(s, ticket) !== undefined;

export const isRunning = (s: RunState, ticket: string): boolean =>
  phaseOf(s, ticket) === 'running';

/** 動いていたが、いまは動いても順番待ちでもないチケット（実行が終わった・止められた） */
export const stoppedBetween = (prev: RunState, next: RunState): string[] =>
  prev.active.map((a) => a.ticket).filter((t) => !isActive(next, t));
