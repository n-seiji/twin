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

export function readRunLog(
  home: TwinHome,
  ticket: string,
  now: Date = new Date(),
): RunEvent[] {
  const oldest = new Date(now.getTime() - RUN_LOG_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10);
  let files: string[];
  try {
    files = fs.readdirSync(home.file('logs'));
  } catch {
    return [];
  }
  const events = files
    .filter((f) => {
      const day = DAY.exec(f)?.[1];
      return day !== undefined && day >= oldest;
    })
    .sort()
    .flatMap((f) => home.readJsonl<Line>(`logs/${f}`))
    .flatMap((l): RunEvent[] =>
      l.ticket === ticket &&
      typeof l.text === 'string' &&
      typeof l.at === 'string' &&
      KINDS.includes(l.event as RunEvent['kind'])
        ? [
            {
              ticket,
              stage: l.stage,
              kind: l.event as RunEvent['kind'],
              text: l.text,
              at: l.at,
            },
          ]
        : [],
    );
  return events.slice(-RUN_LOG_LIMIT);
}
