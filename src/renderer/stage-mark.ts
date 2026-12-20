import { STAGE_LABEL, type Stage, type Ticket } from '../shared/types';
import { el } from './dom';
import { STAGES } from './home';
import type { RowState } from './ticket-list';

/**
 * チケットの面の、段階の印。済み（小さな塗りの丸）、動いている（輪）、あなたの番（朱の四角）、中空（まだ）。
 * paused は、いまの段階にいるが、動いてもいないし本人を待ってもいない（止まった、失敗した、CI 待ち、まだ始めていない）。
 * 動いている印や朱を使うと、いま動いている、本人の番だ、と読めてしまうので、灰の四角にする
 */
export type Mark = 'passed' | 'working' | 'judgement' | 'paused' | 'todo';

const MARK_TEXT: Record<Mark, string> = {
  passed: '済み',
  working: '分身が作業中',
  judgement: 'あなたの番',
  paused: '止まっています',
  todo: 'まだ',
};

export const markEl = (mark: Mark, stage: Stage): HTMLElement =>
  el('i', {
    class: `mk ${mark}`,
    role: 'img',
    'aria-label': `${STAGE_LABEL[stage]}: ${MARK_TEXT[mark]}`,
  });

const CURRENT_MARK: Record<RowState, Mark> = {
  running: 'working',
  queued: 'paused',
  owner: 'judgement',
  paused: 'paused',
  finished: 'passed',
};

/** いまの段階に付ける印 */
export const currentMark = (state: RowState): Mark => CURRENT_MARK[state];

const order = (s: Stage): number => STAGES.findIndex((x) => x.id === s);

/**
 * チケットが通る段階（手順）の印を、段階の順に。完了なら全部が済み。完了前に閉じたものは、いまの段階までが済み。
 * 種類を変えたあとなどで、いまの段階が手順に無いこともある。その段階にもいまの印を付ける
 */
export function stageMarks(
  t: Ticket,
  state: RowState,
): { stage: Stage; mark: Mark }[] {
  const progress = t.stage === 'done' ? Infinity : order(t.stage);
  const route =
    t.stage === 'done' ? t.route : [...new Set([...t.route, t.stage])];
  return STAGES.filter((s) => route.includes(s.id)).map(({ id }) => {
    const at = order(id);
    return {
      stage: id,
      mark:
        at < progress
          ? 'passed'
          : at === progress
            ? currentMark(state)
            : 'todo',
    };
  });
}
