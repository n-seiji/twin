import type { BlockedOperation } from './guard';
import { redact } from './redact';

/**
 * ガードが止めた操作と、ステージの出力にある分身の説明（blocked_actions）を突き合わせる。
 * 説明は本人に見せる情報でしかない。止めた操作は、分身が何と報告しても必ず本人に聞く。
 * 操作は実行されず、承認も記録されず、ガードの規則も緩まない
 */

/** 読む報告の件数の上限。分身の出力は信頼できないので、長い配列を最後まで読まない */
export const MAX_BLOCKED_REPORTS = 20;

export interface BlockedReport {
  /** 止めた操作の番号（1 始まり。止められたときに分身へ伝えた番号） */
  ref: number;
  purpose: string;
  instead?: string;
  needed: boolean;
  without?: string;
  /** 勧める案。「操作なしで続ける」だけ。本人が実行する案は、分身の言い分では勧めない */
  recommend?: 'without';
}

export interface BlockedItem {
  op: BlockedOperation;
  report?: BlockedReport;
}

const TEXT_MAX = 200;

/**
 * 分身の文章は外から来る信頼できない文字列。コメントにはそのまま書かず、1 行にして短く切り、秘密を伏せ、
 * 印（<!-- -->）や折りたたみ（<details>）を作れる「<」を全角にする。1 行なので、見出し・番号付きの行も作れない。
 * リポジトリは公開なので、通知（@）、画像・リンク（[ ]）、URL の自動リンクにもならないようにする
 */
export function agentText(v: unknown, max = TEXT_MAX): string {
  if (typeof v !== 'string') return '';
  const chars = [
    ...redact(v)
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .replace(/</g, '＜')
      .replace(/@/g, '＠')
      .replace(/\[/g, '［')
      .replace(/\]/g, '］')
      .replace(/:\/\//g, '：//')
      .replace(/\bwww\./gi, 'www．')
      .replace(/\s+/g, ' ')
      .trim(),
  ];
  return chars.length > max
    ? `${chars.slice(0, max - 1).join('')}…`
    : chars.join('');
}

/**
 * ステージの出力の blocked_actions を読む。形の崩れた項目は捨てる（捨てると「説明なし」になる）。
 * 同じ番号が 2 回以上ある報告は、どれが本当か分からないので全部捨てる。件数は MAX_BLOCKED_REPORTS まで
 */
export function parseBlockedReports(v: unknown): BlockedReport[] {
  if (!Array.isArray(v)) return [];
  const raw = (v as Record<string, unknown>[])
    .slice(0, MAX_BLOCKED_REPORTS)
    .filter((r) => r && typeof r === 'object');
  const count = new Map<number, number>();
  for (const r of raw)
    if (Number.isInteger(r.ref))
      count.set(r.ref as number, (count.get(r.ref as number) ?? 0) + 1);
  const reports: BlockedReport[] = [];
  for (const r of raw) {
    const purpose = agentText(r.purpose);
    if (
      !Number.isInteger(r.ref) ||
      (r.ref as number) < 1 ||
      count.get(r.ref as number) !== 1 ||
      !purpose ||
      typeof r.needed !== 'boolean'
    )
      continue;
    const instead = agentText(r.instead);
    const without = agentText(r.without);
    reports.push({
      ref: r.ref as number,
      purpose,
      needed: r.needed,
      ...(instead ? { instead } : {}),
      ...(without ? { without } : {}),
      ...(r.recommend === 'without' ? { recommend: 'without' as const } : {}),
    });
  }
  return reports;
}

/** 止めた操作に、番号が合う報告を付ける。操作は 1 件も減らさない（全部本人に聞く） */
export function attachReports(
  blocked: BlockedOperation[],
  reports: BlockedReport[],
): BlockedItem[] {
  return blocked.map((op, i) => {
    const report = reports.find((r) => r.ref === i + 1);
    return { op, ...(report ? { report } : {}) };
  });
}
