import type { Ticket, TicketKind } from '../shared/types';

/** チケットの片付け（閉じる 2 つと、任せるのをやめる）。チケットの面の下と、一覧の行の操作が同じものを使う */

export interface TidyAction {
  label: string;
  progress: string;
  /** 確かめる文 */
  confirm: string;
  /** 何件かをまとめて行うときの、確かめる文 */
  confirmMany: (n: number) => string;
  run: (ticketId: string) => Promise<unknown>;
}

export const TIDY_ACTIONS: TidyAction[] = [
  {
    label: '完了にして閉じる',
    progress: '閉じています…',
    confirm: 'この Issue を、完了にして GitHub で閉じます。閉じますか？',
    confirmMany: (n) =>
      `${n} 件の Issue を、完了にして GitHub で閉じます。閉じますか？`,
    run: (id) => window.twin.closeTicket(id, 'completed'),
  },
  {
    label: 'やらないで閉じる',
    progress: '閉じています…',
    confirm:
      'この Issue を、やらないことにして GitHub で閉じます。閉じますか？',
    confirmMany: (n) =>
      `${n} 件の Issue を、やらないことにして GitHub で閉じます。閉じますか？`,
    run: (id) => window.twin.closeTicket(id, 'not_planned'),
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
  refresh: (id: string) => Promise<void>;
  setKind: (id: string, kind: TicketKind) => Promise<unknown>;
}) {
  const tidying = new Map<string, TidyAction>();
  const changing = new Map<string, TicketKind>();
  const redraw = (id: string) => {
    view.redrawList();
    view.paneOf(id)?.redrawActions();
  };
  return {
    pendingTidy: (id: string) => tidying.get(id),
    pendingKind: (id: string) => changing.get(id),
    async runTidy(id: string, action: TidyAction) {
      if (tidying.has(id)) return;
      tidying.set(id, action);
      try {
        redraw(id);
        try {
          await action.run(id);
        } finally {
          // 閉じたあとの印の削除だけが失敗した場合も、閉じた状態を取り直す。
          await view.refresh(id);
        }
      } finally {
        tidying.delete(id);
        redraw(id);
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
