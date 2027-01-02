import type { RunState, Ticket } from '../shared/types';

/** 実行の状態の読み方。「動いている」「順番待ち」「どちらでもない」を、画面のあちこちで同じ意味に読むための 1 か所 */

export const NO_RUNS: RunState = { active: [], last: {} };

/** 順番待ちの行に、動いている行の「いま何をしているか」の代わりに出す文 */
export const QUEUED_TEXT = '順番を待っています';

/** 本人の答えは投稿済みなのに、実行が動いていない（本人が止めた、または失われた）ものの言い方 */
export const ANSWERED_STOPPED_TEXT = '返事済み・止まっています';

/** 実行を止めるボタンの名前。動いているものは「止める」、順番待ちのものは、動いていないので「順番から外す」 */
export const STOP_LABEL = '止める';
export const UNQUEUE_LABEL = '順番から外す';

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

/**
 * 一覧とホームに見せる状態。自分で終わった実行（ending）は、一覧を読み直すまで動いているものに残す
 * （古い一覧のままだと、次の段階に進んだものまで「止まっている」と見える）
 */
export const withEnding = (
  s: RunState,
  ending: ReadonlyMap<string, Phase>,
): RunState => ({
  ...s,
  active: [
    ...s.active,
    ...[...ending].map(([ticket, phase]) => ({ ticket, phase })),
  ],
});

/** 新しく動き始めた課題だけ前の警告を消す。停止や順番待ちからの移行では残す。 */
export const startedBetween = (prev: RunState, next: RunState): string[] =>
  next.active.map((a) => a.ticket).filter((id) => !isActive(prev, id));

/** 画面に並べる、動いているものと順番待ち。動いているものが先で、順番待ちは順番の並びのまま。一覧に無いチケットは出さない */
export function activeTickets(
  tickets: Ticket[],
  s: RunState,
): { ticket: Ticket; phase: Phase }[] {
  const rows = s.active.flatMap((a) => {
    const ticket = tickets.find((t) => t.id === a.ticket);
    return ticket ? [{ ticket, phase: a.phase }] : [];
  });
  return [
    ...rows.filter((r) => r.phase === 'running'),
    ...rows.filter((r) => r.phase === 'queued'),
  ];
}
