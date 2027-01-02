import type {
  CloseReason,
  CloseResult,
  Ticket,
  TicketKind,
} from '../shared/types';
import { errorText } from './dom';

/** チケットの片付け（閉じる 2 つと、任せるのをやめる）。チケットの面の下と、一覧の行の操作が同じものを使う */

export interface TidyAction {
  label: string;
  progress: string;
  /** 確かめる文 */
  confirm: string;
  /** 何件かをまとめて行うときの、確かめる文 */
  confirmMany: (n: number) => string;
  reason?: CloseReason;
  run: (ticketId: string) => Promise<CloseResult>;
}

const close = (reason: CloseReason) => ({
  reason,
  run: (id: string) => window.twin.closeTicket(id, reason),
});

export function afterClose(
  tickets: readonly Ticket[],
  closed: Ticket,
  reason: CloseReason,
): Ticket[] {
  if (reason === 'not_planned')
    return tickets.filter((t) => t.id !== closed.id);
  return tickets.map((t) =>
    t.id === closed.id
      ? {
          ...t,
          state: closed.state,
          stage: closed.stage,
          needsHuman: false,
          closedAt: closed.closedAt,
          updatedAt: closed.updatedAt,
          labels: closed.labels,
        }
      : t,
  );
}

export const TIDY_ACTIONS: TidyAction[] = [
  {
    label: '完了にして閉じる',
    progress: '閉じています…',
    confirm: 'この Issue を、完了にして GitHub で閉じます。閉じますか？',
    confirmMany: (n) =>
      `${n} 件の Issue を、完了にして GitHub で閉じます。閉じますか？`,
    ...close('completed'),
  },
  {
    label: 'やらないで閉じる',
    progress: '閉じています…',
    confirm:
      'この Issue を、やらないことにして GitHub で閉じます。閉じますか？',
    confirmMany: (n) =>
      `${n} 件の Issue を、やらないことにして GitHub で閉じます。閉じますか？`,
    ...close('not_planned'),
  },
  {
    label: '任せるのをやめる',
    progress: '外しています…',
    confirm:
      '分身はこの Issue を扱わなくなります。Issue は開いたままです。やめますか？',
    confirmMany: (n) =>
      `分身は ${n} 件の Issue を扱わなくなります。Issue は開いたままです。やめますか？`,
    run: (id) => window.twin.releaseTicket(id),
  },
];

export type TicketActions = ReturnType<typeof createTicketActions>;

// 操作中に画面を移れるので、押したときのボタンや面を覚えず、描くたびに今の面を引く。
export function createTicketActions(view: {
  redrawList: () => void;
  paneOf: (id: string) => { redrawActions: () => void } | undefined;
  closed: (ticket: Ticket, reason: CloseReason) => void;
  /** 1 件の片付けができた（閉じない「任せるのをやめる」も）。前の失敗の知らせを消す */
  tidied: (id: string) => void;
  refresh: (id: string) => Promise<void>;
  setKind: (id: string, kind: TicketKind) => Promise<unknown>;
}) {
  const tidying = new Map<string, TidyAction>();
  const changing = new Map<string, TicketKind>();
  const redraw = (id: string) => {
    view.redrawList();
    view.paneOf(id)?.redrawActions();
  };
  const applyClose = (action: TidyAction, result: CloseResult) => {
    if (action.reason && result.state === 'closed')
      view.closed(result, action.reason);
  };
  return {
    applyClose,
    pendingTidy: (id: string) => tidying.get(id),
    pendingKind: (id: string) => changing.get(id),
    async runTidy(
      id: string,
      action: TidyAction,
      failed: (message: string) => void,
    ) {
      if (tidying.has(id)) return;
      tidying.set(id, action);
      const finish = () => {
        tidying.delete(id);
        redraw(id);
      };
      let result: CloseResult;
      try {
        redraw(id);
        result = await action.run(id);
      } catch (error) {
        finish();
        failed(errorText(error));
        return view.refresh(id);
      }
      try {
        view.tidied(id);
        applyClose(action, result);
        if (result.labelError) failed(result.labelError);
        await view.refresh(id);
      } finally {
        finish();
      }
    },
    async changeKind(id: string, kind: TicketKind) {
      if (changing.has(id)) return;
      changing.set(id, kind);
      try {
        view.paneOf(id)?.redrawActions();
        await view.setKind(id, kind);
        await view.refresh(id);
      } finally {
        changing.delete(id);
        view.paneOf(id)?.redrawActions();
      }
    },
  };
}

/** 実行中・順番待ちのチケットと、閉じた Issue には出さない */
export const canTidy = (t: Ticket, active: boolean): boolean =>
  !active && t.state !== 'closed';
