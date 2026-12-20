import fs from 'node:fs';
import type { RunEvent, Stage } from '../shared/types';
import type { TwinHome } from './home';

/** logs/<日付>.jsonl に書いた実行の記録を、チケットごとに読み戻す。アプリを起動し直しても「実行の記録」を見せるため */

export const RUN_LOG_DAYS = 7;
export const RUN_LOG_LIMIT = 500;

const KINDS: RunEvent['kind'][] = [
  'info',
  'stage',
  'agent',
  'tool',
  'denied',
  'escalated',
  'error',
  'done',
];
const DAY = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

interface Line {
  ticket?: string;
  stage?: Stage;
  event?: string;
  text?: string;
  at?: string;
}

/** 直近 RUN_LOG_DAYS 日のログを 1 度だけ読み、チケットごとに分ける（各チケット最後の RUN_LOG_LIMIT 件） */
export function readRunLogs(
  home: TwinHome,
  now: Date = new Date(),
): Map<string, RunEvent[]> {
  const oldest = new Date(now.getTime() - RUN_LOG_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const byTicket = new Map<string, RunEvent[]>();
  let files: string[];
  try {
    files = fs.readdirSync(home.file('logs'));
  } catch {
    return byTicket;
  }
  const lines = files
    .filter((f) => {
      const day = DAY.exec(f)?.[1];
      return day !== undefined && day >= oldest;
    })
    .sort()
    .flatMap((f) => home.readJsonl<Line>(`logs/${f}`));
  for (const l of lines) {
    if (
      typeof l.ticket !== 'string' ||
      typeof l.text !== 'string' ||
      typeof l.at !== 'string' ||
      !KINDS.includes(l.event as RunEvent['kind'])
    )
      continue;
    const events = byTicket.get(l.ticket) ?? [];
    events.push({
      ticket: l.ticket,
      stage: l.stage,
      kind: l.event as RunEvent['kind'],
      text: l.text,
      at: l.at,
    });
    byTicket.set(l.ticket, events);
  }
  for (const [ticket, events] of byTicket)
    byTicket.set(ticket, events.slice(-RUN_LOG_LIMIT));
  return byTicket;
}

export function readRunLog(
  home: TwinHome,
  ticket: string,
  now: Date = new Date(),
): RunEvent[] {
  return readRunLogs(home, now).get(ticket) ?? [];
}
