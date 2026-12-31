import type { Ticket, TicketDetail } from '../shared/types';

// 優先度の変更は Issue の更新日時に表れない。先読みと読み直しのどちらも、保存時刻が新しい方を使う。
export function withLatestPriority(
  ticket: Ticket,
  known: Ticket['priority'],
): Ticket {
  return known && (!ticket.priority || known.at >= ticket.priority.at)
    ? { ...ticket, priority: known }
    : ticket;
}

export function paneScroll({
  reopened,
  hadConsult,
  consult,
  atBottom,
}: {
  reopened: boolean;
  hadConsult: boolean;
  consult: boolean;
  atBottom: boolean;
}) {
  if (reopened || hadConsult !== consult) return consult ? 'top' : 'bottom';
  return !consult && atBottom ? 'bottom' : 'keep';
}

export function createTicketDetails() {
  const entries = new Map<string, { detail?: TicketDetail }>();

  return {
    begin(id: string) {
      // 同じチケットを並行して読むとき、先に始めた読み取りは古い入れ物にだけ書く。
      const entry = { ...entries.get(id) };
      entries.set(id, entry);
      return (detail: TicketDetail) => {
        entry.detail = detail;
      };
    },
    get(t: Ticket): TicketDetail | undefined {
      const d = entries.get(t.id)?.detail;
      if (
        d?.ticket.updatedAt !== t.updatedAt ||
        d.ticket.answeredConsultation !== t.answeredConsultation
      )
        return undefined;
      return { ...d, ticket: withLatestPriority(d.ticket, t.priority) };
    },
    retain(tickets: readonly Ticket[]) {
      const ids = new Set(tickets.map((t) => t.id));
      for (const id of entries.keys()) if (!ids.has(id)) entries.delete(id);
    },
  };
}

export function sameDetail(a: TicketDetail, b: TicketDetail): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
