import type { Ticket } from '../shared/types';
import { stageNow, stageTrack } from './home';
import { currentKinds } from './kinds';
import { el } from './dom';

// 6 つの段階の点と線。ホームの行と、ホームの相談のカードが同じものを使う。

export type RowStatus = 'waiting' | 'running' | 'idle';

/** 6 つの段階の点と線。読み上げには段階の状態を渡す */
export function track(t: Ticket, status: RowStatus): HTMLElement {
  return el(
    'span',
    {
      class: 'track',
      role: 'img',
      'aria-label': `${stageNow(t, currentKinds())}（${STATUS_TEXT[status]}）`,
    },
    ...stageTrack(t, status).map((s) => el('i', { class: `node ${s.state}` })),
  );
}

const STATUS_TEXT: Record<RowStatus, string> = {
  waiting: 'あなたの判断待ち',
  running: '実行中',
  idle: '止まっています',
};
