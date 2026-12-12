import fs from 'node:fs';
import type { TwinHome } from './home';
import {
  STAGE_LABEL,
  TICKET_SUMMARY_MAX_CHARS,
  type Stage,
  type TicketSummary,
} from '../shared/types';

/**
 * リードが各ステージで書く ticket_summary: 「このチケットは何か」の 1〜2 文（声に出して読める日本語）。
 * エージェントの文なので、形と長さは境界（parseTicketSummary）で確かめ、壊れていてもステージは失敗させず、落とすか切り詰める。
 * 公開の GitHub コメントにも、読み取り専用の相談の文脈（chat-context.ts）にも、返答の分類にも載せない。
 */

/** `state/ticket-summaries.jsonl`（TWIN_HOME）の 1 行 */
export interface TicketSummaryRecord extends TicketSummary {
  ticket: string;
}

export const TICKET_SUMMARIES_FILE = 'state/ticket-summaries.jsonl';

const isRecord = (v: unknown): v is TicketSummaryRecord => {
  const o = v as TicketSummaryRecord | null;
  return (
    typeof o === 'object' &&
    o !== null &&
    typeof o.ticket === 'string' &&
    typeof o.text === 'string' &&
    typeof o.at === 'string' &&
    typeof o.stage === 'string' &&
    Object.hasOwn(STAGE_LABEL, o.stage)
  );
};

/** 外から来る値を、1 つの段落の文字列にする。文字列でない、空、は捨てる。あらゆる空白（改行、行・段落の区切り、全角や不間断の空白）の連なりを空白 1 つにまとめ、長ければ切る */
export function parseTicketSummary(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const text = [...v.replace(/\s+/gu, ' ').trim()]
    .slice(0, TICKET_SUMMARY_MAX_CHARS)
    .join('')
    .trim();
  return text === '' ? undefined : text;
}

/** そのチケットの最新の 1 件。records は、ファイルの行そのまま（形は確かめる） */
export function latestTicketSummary(
  records: unknown[],
  ticket: string,
): TicketSummary | undefined {
  const r = records.filter(isRecord).findLast((x) => x.ticket === ticket);
  return r ? { text: r.text, stage: r.stage as Stage, at: r.at } : undefined;
}

/**
 * チケットごとに最新の 1 行だけを残して書く（読むのはチケットを開くたびに全体なので、増やし続けない）。
 * 書き換えの途中で壊れないよう、一時ファイルに書いてから置き換える
 */
export function saveTicketSummary(
  home: TwinHome,
  record: TicketSummaryRecord,
): void {
  const kept = home
    .readJsonl<unknown>(TICKET_SUMMARIES_FILE)
    .filter(isRecord)
    .filter((r) => r.ticket !== record.ticket);
  const tmp = home.file(`${TICKET_SUMMARIES_FILE}.tmp`);
  fs.writeFileSync(
    tmp,
    [...kept, record].map((r) => JSON.stringify(r)).join('\n') + '\n',
    { mode: 0o600 },
  );
  fs.renameSync(tmp, home.file(TICKET_SUMMARIES_FILE));
}
