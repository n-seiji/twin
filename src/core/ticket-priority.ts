import type { TwinHome } from './home';
import type { TicketPriority } from '../shared/priority';
import type { Ticket } from '../shared/types';

/**
 * チケットの優先度（急ぎ × 大事）。GitHub のラベルではなく、アプリの記録（`state/ticket-priority.jsonl`）に持つ。
 * 追記専用で、チケットごとに最新の 1 行が勝つ。振り分けで分身が付け（by: twin）、本人が画面で変える（by: owner）。
 * 本人が付けたものは、分身が後から書き換えない
 */

export const TICKET_PRIORITY_FILE = 'state/ticket-priority.jsonl';

interface Record_ extends TicketPriority {
  ticket: string;
}

/** 理由として残す長さの上限（1 行） */
const REASON_MAX_CHARS = 200;

const isRecord = (v: unknown): v is Record_ => {
  const o = v as Record_ | null;
  return (
    typeof o === 'object' &&
    o !== null &&
    typeof o.ticket === 'string' &&
    typeof o.urgent === 'boolean' &&
    typeof o.important === 'boolean' &&
    typeof o.reason === 'string' &&
    (o.by === 'twin' || o.by === 'owner') &&
    typeof o.at === 'string'
  );
};

/** エージェントの理由を 1 行にして、長ければ切る。文字列でなければ空 */
export function oneLineReason(v: unknown): string {
  if (typeof v !== 'string') return '';
  return [...v.replace(/\s+/gu, ' ').trim()]
    .slice(0, REASON_MAX_CHARS)
    .join('');
}

/** チケット id → 最新の優先度。形の合わない行は捨てる */
export function storedPriorities(
  home: Pick<TwinHome, 'readJsonl'>,
  strict = false,
): Record<string, TicketPriority> {
  const out: Record<string, TicketPriority> = {};
  for (const r of home.readJsonl<unknown>(TICKET_PRIORITY_FILE, { strict })) {
    if (!isRecord(r)) continue;
    const { ticket, ...priority } = r;
    out[ticket] = priority;
  }
  return out;
}

function savePriority(home: TwinHome, record: Record_) {
  home.appendJsonl(TICKET_PRIORITY_FILE, record, {
    what: '優先度',
    impact: '優先度は変更されていません。',
  });
}

/**
 * 分身の判断を残す。本人が付けたものがあれば書かずに false を返す。
 * 判断は追記だけなので、同じチケットの前の判断は残る（最新が勝つ）
 */
export function recordTwinPriority(
  home: TwinHome,
  ticket: string,
  p: { urgent: boolean; important: boolean; reason: string },
  now: Date = new Date(),
): boolean {
  if (storedPriorities(home, true)[ticket]?.by === 'owner') return false;
  savePriority(home, {
    ticket,
    urgent: p.urgent,
    important: p.important,
    reason: oneLineReason(p.reason),
    by: 'twin',
    at: now.toISOString(),
  } satisfies Record_);
  return true;
}

/** 本人が変えた優先度を残す。形は境界で確かめる */
export function recordOwnerPriority(
  home: TwinHome,
  ticket: string,
  p: { urgent: boolean; important: boolean },
  now: Date = new Date(),
): TicketPriority {
  if (typeof p?.urgent !== 'boolean' || typeof p?.important !== 'boolean')
    throw new Error('急ぎと大事は、どちらも true か false で指定してください');
  const record: Record_ = {
    ticket,
    urgent: p.urgent,
    important: p.important,
    reason: '',
    by: 'owner',
    at: now.toISOString(),
  };
  savePriority(home, record);
  const { ticket: _t, ...priority } = record;
  return priority;
}

/** 一覧のチケットに、記録した優先度を付ける。読めなくても一覧は出す（付けずに返す） */
export function attachPriorities(
  home: Pick<TwinHome, 'readJsonl'>,
  tickets: Ticket[],
): Ticket[] {
  const all = storedPriorities(home);
  return tickets.map((t) => {
    const priority = all[t.id];
    return priority ? { ...t, priority } : t;
  });
}
