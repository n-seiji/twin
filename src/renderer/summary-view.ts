import { escapeHiddenChars } from '../shared/printable';
import { TICKET_SUMMARY_MAX_CHARS, type TicketSummary } from '../shared/types';
import { el } from './dom';

/**
 * チケットの面の頭に固定する、口頭で読める短い 2 つの文。分身が書いた「何の件か」（あれば）と、本体が組んだ「いまの状況」。
 * 分身の文は信用できず、状況の文を装えるので、出どころを色ではなく言葉と構造で分ける:
 * 分身の文は「分身の説明: 」で始まる自分の段落、状況の文は必ず最後の別の段落（本文の色）
 */

/** 読み上げても、どれが分身の文か分かる前置き。声に出す文の一部なので、見出しの記号にしない */
export const SAID_LABEL = '分身の説明: ';

/**
 * 描く分身の文。隠す文字は先に見える \u{XXXX} にし、200 文字で切るのはその後（ゼロ幅の文字 300 個が 1,600 文字に広がらないように）。
 * 切ったら「…」を付ける
 */
export function renderedSaid(text: string): string {
  const chars = [...escapeHiddenChars(text)];
  return chars.length > TICKET_SUMMARY_MAX_CHARS
    ? `${chars.slice(0, TICKET_SUMMARY_MAX_CHARS - 1).join('')}…`
    : chars.join('');
}

export function summaryBlock(
  summary: TicketSummary | undefined,
  status: string,
): HTMLElement {
  const said = summary ? renderedSaid(summary.text) : '';
  return el(
    'div',
    { class: 'pane-summary' },
    // 3 行に収めて枠が面の本体を押しつぶさないようにする。切れた分は title で読める
    said
      ? el('p', { class: 'said', title: said }, `${SAID_LABEL}${said}`)
      : null,
    el('p', { class: 'status' }, status),
  );
}
