import { escapeHiddenChars } from '../shared/printable';
import { TICKET_SUMMARY_MAX_CHARS, type TicketSummary } from '../shared/types';
import { el } from './dom';

/**
 * チケットの面の頭に固定する、口頭で読める短い段落。分身が書いた「何の件か」（あれば）のあとに、本体が組んだ「いまの状況」を置く。
 * 分身の文は信用できないので、テキストとして入れ、隠す文字は見える形にし、長さは描くときにも切る。
 * 状況の文は必ず最後に、別の色で出す（分身の文が、本体の文を装えないように）
 */
export function summaryBlock(
  summary: TicketSummary | undefined,
  status: string,
): HTMLElement {
  const said = summary
    ? escapeHiddenChars(
        [...summary.text].slice(0, TICKET_SUMMARY_MAX_CHARS).join(''),
      )
    : '';
  return el(
    'p',
    { class: 'pane-summary' },
    said ? el('span', { class: 'said' }, said) : null,
    said ? ' ' : null,
    el('span', { class: 'status' }, status),
  );
}
