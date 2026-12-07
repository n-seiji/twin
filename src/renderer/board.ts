import type { Stage, Ticket, TicketAsk } from '../shared/types';
import { STAGES, agoLabel, homeBoard } from './home';

// ボード（すべてを段階ごとに見る画面）の列分け。状態の分け方はホームと同じ homeBoard を使い、
// ここでは段階の列に並べ替えるだけにする（ホームとボードで、同じチケットの状態が食い違わないように）。

export type CardState = 'waiting' | 'running' | 'stopped' | 'finished';

export interface BoardCard {
  ticket: Ticket;
  state: CardState;
  /** 判断待ちのとき、聞かれていること（読めていなければ題） */
  headline?: string;
  /** 止まっている、または終わったときの、理由や結果の 1 文。実行中は画面が、いま何をしているかを出す */
  note?: string;
}

export interface BoardColumn {
  stage: Stage;
  label: string;
  /** 出すカード。判断待ち、実行中、止まっている、の順（完了の列は更新が新しい順）。完了は上限まで */
  cards: BoardCard[];
  /** 上限を超えている件数（完了の列だけ）。開いていれば全部出しているので、畳める印にだけ使う */
  over: number;
}

/** 完了の列に出す上限。それより古いものは「ほか N 件」に畳む */
export const DONE_CAP = 10;

export interface BoardSummary {
  yours: number;
  running: number;
  stopped: number;
}

const finishedNote = (t: Ticket): string =>
  `${t.state === 'closed' ? 'Issue を閉じました' : '完了'}・${agoLabel(t.updatedAt)}`;

/**
 * 全チケットを、いまの段階の列に 1 度ずつ並べる。完了と閉じたものは完了の列。
 * 列は STAGES の順で、空の列も返す（段階の順をいつも読めるように）
 */
export function boardColumns(
  tickets: Ticket[],
  runningId: string | undefined,
  askOf: (t: Ticket) => TicketAsk | undefined,
  ciWaitingId: string | undefined,
  expandDone = false,
): { columns: BoardColumn[]; summary: BoardSummary } {
  const hb = homeBoard(tickets, runningId, askOf);
  const cards: BoardCard[] = [
    ...hb.yours.flatMap((g) =>
      g.rows.map(
        (r): BoardCard => ({
          ticket: r.ticket,
          state: 'waiting',
          headline: r.headline,
        }),
      ),
    ),
    ...hb.running.map((ticket): BoardCard => ({ ticket, state: 'running' })),
    ...hb.stopped.map(
      (ticket): BoardCard => ({
        ticket,
        state: 'stopped',
        note:
          ticket.id === ciWaitingId
            ? 'CI の結果待ち'
            : `止まっています・${agoLabel(ticket.updatedAt)}`,
      }),
    ),
    ...hb.done.map(
      (ticket): BoardCard => ({
        ticket,
        state: 'finished',
        note: finishedNote(ticket),
      }),
    ),
  ];
  // 完了と閉じたものは、段階が done でなくても完了の列に置く
  const columnOf = (c: BoardCard): Stage =>
    c.state === 'finished' ? 'done' : c.ticket.stage;
  return {
    columns: STAGES.map(({ id, label }) => {
      const all = cards.filter((c) => columnOf(c) === id);
      const capped = id === 'done' && !expandDone;
      return {
        stage: id,
        label,
        cards: capped ? all.slice(0, DONE_CAP) : all,
        over: id === 'done' ? Math.max(0, all.length - DONE_CAP) : 0,
      };
    }),
    summary: {
      yours: hb.counts.yours,
      running: hb.counts.running,
      stopped: hb.stopped.length,
    },
  };
}
