import type { Ticket, TicketDetail, TwinApi } from '../shared/types';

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

export interface DetailPreview {
  current: () => Ticket | undefined;
  show: (detail: TicketDetail) => void;
}

interface Entry {
  detail?: TicketDetail;
  reading?: boolean;
  warm?: Promise<TicketDetail | undefined>;
  retryAt?: number;
}

function matching(t: Ticket, d?: TicketDetail) {
  if (
    d?.ticket.id !== t.id ||
    d.ticket.updatedAt !== t.updatedAt ||
    d.ticket.answeredConsultation !== t.answeredConsultation
  )
    return undefined;
  return { ...d, ticket: withLatestPriority(d.ticket, t.priority) };
}

export function createTicketDetails(read: TwinApi['getTicket']) {
  const entries = new Map<string, Entry>();
  let busyUntil = 0;
  const get = (t: Ticket) => matching(t, entries.get(t.id)?.detail);

  return {
    get,
    put(detail: TicketDetail) {
      entries.set(detail.ticket.id, { detail });
    },
    async load(
      id: string,
      onMerge?: (reason: string) => void,
      preview?: DetailPreview,
    ) {
      const previous = entries.get(id);
      // 古い取得が後から終わっても、この入れ物には書けない。
      const entry: Entry = {
        detail: previous?.detail,
        reading: true,
        retryAt: previous?.retryAt,
      };
      entries.set(id, entry);
      if (preview && previous?.warm) {
        void previous.warm.then((d) => {
          if (!d || !entry.reading || entries.get(id) !== entry) return;
          const current = preview.current();
          const early = current && matching(current, d);
          if (early) preview.show(early);
        });
      }
      try {
        entry.detail = await read(id, onMerge);
        return entry.detail;
      } finally {
        entry.reading = false;
      }
    },
    warm(t: Ticket, visible: () => boolean) {
      const timer = setTimeout(() => {
        const previous = entries.get(t.id);
        const now = Date.now();
        if (
          now < busyUntil ||
          t.needsHuman ||
          !visible() ||
          get(t) ||
          previous?.reading ||
          now < (previous?.retryAt ?? 0)
        )
          return;
        // 返らない先読みがほかの行を塞ぐのは最大 30 秒。
        const until = now + 30000;
        busyUntil = until;
        const entry: Entry = { retryAt: until };
        entries.set(t.id, entry);
        entry.warm = read(t.id)
          .then(
            (d) => {
              if (Date.now() >= until) return;
              entry.detail = d;
              return d;
            },
            () => undefined,
          )
          .finally(() => {
            if (busyUntil === until) busyUntil = 0;
            entry.warm = undefined;
          });
      }, 125);
      return () => clearTimeout(timer);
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
