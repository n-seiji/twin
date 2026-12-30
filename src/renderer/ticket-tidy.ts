import type { Ticket } from '../shared/types';

/** チケットの片付け（閉じる 2 つと、任せるのをやめる）。チケットの面の下と、一覧の行の操作が同じものを使う */

export interface TidyAction {
  label: string;
  /** 確かめる文 */
  confirm: string;
  /** 何件かをまとめて行うときの、確かめる文 */
  confirmMany: (n: number) => string;
  run: (ticketId: string) => Promise<unknown>;
}

export const TIDY_ACTIONS: TidyAction[] = [
  {
    label: '完了にして閉じる',
    confirm: 'この Issue を、完了にして GitHub で閉じます。閉じますか？',
    confirmMany: (n) =>
      `${n} 件の Issue を、完了にして GitHub で閉じます。閉じますか？`,
    run: (id) => window.twin.closeTicket(id, 'completed'),
  },
  {
    label: 'やらないで閉じる',
    confirm:
      'この Issue を、やらないことにして GitHub で閉じます。閉じますか？',
    confirmMany: (n) =>
      `${n} 件の Issue を、やらないことにして GitHub で閉じます。閉じますか？`,
    run: (id) => window.twin.closeTicket(id, 'not_planned'),
  },
  {
    label: '任せるのをやめる',
    confirm:
      '分身はこの Issue を扱わなくなります。Issue は開いたままです。やめますか？',
    confirmMany: (n) =>
      `分身は ${n} 件の Issue を扱わなくなります。Issue は開いたままです。やめますか？`,
    run: (id) => window.twin.releaseTicket(id),
  },
];

/** 実行中・順番待ちのチケットと、閉じた Issue には出さない */
export const canTidy = (t: Ticket, active: boolean): boolean =>
  !active && t.state !== 'closed';
