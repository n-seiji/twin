import { currentEscalation } from '../shared/escalation';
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
  startup?: { until: number; result: Promise<TicketDetail | undefined> };
  warm?: Promise<TicketDetail | undefined>;
  retryAt?: number;
}

const sameVersion = (a: Ticket, b?: Ticket) =>
  a.id === b?.id &&
  a.updatedAt === b.updatedAt &&
  a.answeredConsultation === b.answeredConsultation;

export function shouldRefreshPane(
  listed: Ticket,
  shown: Ticket,
  failed: Ticket | undefined,
  manual: boolean,
) {
  return (
    listed.id === shown.id &&
    (manual || (!sameVersion(listed, shown) && !sameVersion(listed, failed)))
  );
}

function matching(t: Ticket, d?: TicketDetail) {
  if (!d || !sameVersion(t, d.ticket)) return undefined;
  return { ...d, ticket: withLatestPriority(d.ticket, t.priority) };
}

// 起動時の先読みを使うのも、待つのも、この時間まで。過ぎたら普段どおり読む。
const STARTUP_MS = 10_000;

export function createTicketDetails(read: TwinApi['getTicket']) {
  const entries = new Map<string, Entry>();
  let busyUntil = 0;
  const get = (t: Ticket) => matching(t, entries.get(t.id)?.detail);

  return {
    get,
    put(detail: TicketDetail) {
      entries.set(detail.ticket.id, { detail });
    },
    warmFirst(id: string) {
      const fetched = read(id).then(
        (d) =>
          d.ticket.needsHuman &&
          !d.pullRequestErrors.length &&
          currentEscalation(d.comments)
            ? d
            : undefined,
        () => undefined,
      );
      const result = Promise.race([
        fetched,
        new Promise<undefined>((done) =>
          setTimeout(() => done(undefined), STARTUP_MS),
        ),
      ]);
      entries.set(id, { startup: { until: Date.now() + STARTUP_MS, result } });
      return result;
    },
    async load(
      target: string | Ticket,
      onMerge?: (reason: string) => void,
      preview?: DetailPreview,
    ) {
      const id = typeof target === 'string' ? target : target.id;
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
        const startup = previous?.startup;
        const early =
          typeof target !== 'string' && startup && Date.now() < startup.until
            ? matching(target, await startup.result)
            : undefined;
        entry.detail = early ?? (await read(id, onMerge));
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

// 一覧が面の読み取りに相乗りするのは、実際に取得している間だけ。
export function createPaneRefresh(loadDetails: (paneId?: string) => void) {
  let reading: { id: string; forList: boolean } | undefined;
  let hidden: string | undefined;
  let composing: Pick<Node, 'isConnected'> | undefined;
  let pending: (() => void) | undefined;
  const drawWhenReady = () => {
    if (composing?.isConnected) return;
    composing = undefined;
    const draw = pending;
    pending = undefined;
    draw?.();
  };
  const loadList = () => {
    if (reading) reading.forList = true;
    loadDetails(reading?.id);
  };
  return {
    loadList,
    reading: () => reading !== undefined,
    async read(id: string, fetch: () => Promise<void>) {
      hidden = undefined;
      const current = { id, forList: false };
      reading = current;
      try {
        await fetch();
      } finally {
        if (reading === current) reading = undefined;
        // 失敗・見送り・版違いで相談が足りない場合は一覧で補う。
        if (current.forList) loadList();
      }
    },
    deferHidden(id: string, visible: boolean) {
      if (!visible) hidden = id;
      return !visible;
    },
    resume(id: string | undefined) {
      const resume = hidden !== undefined && hidden === id;
      hidden = undefined;
      return resume;
    },
    compositionStart(input: Pick<Node, 'isConnected'>) {
      composing = input;
    },
    compositionEnd() {
      composing = undefined;
      // 確定の input が届くまで、入力欄を DOM から外さない。
      setTimeout(drawWhenReady, 0);
    },
    show(draw: () => void) {
      // 変換中の欄が外れると compositionend が来ない。次に開く面まで待たせない。
      pending = draw;
      drawWhenReady();
    },
  };
}
