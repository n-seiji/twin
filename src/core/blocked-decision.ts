import { describeBlocked } from '../shared/blocked';
import type { BlockedOperation, EscalationKind } from './guard';
import { redact } from './redact';

/**
 * ガードが止めた操作を、ステージの出力にある分身の説明と突き合わせて、本人に聞くか聞かないかを決める。
 * 分身の「もう要らない」は、聞くのをやめる方向にしか働かない。操作は実行されず、承認も記録されず、ガードの規則も緩まない
 */

/**
 * 「もう要らない」と報告されたら、本人に聞かずに済ませてよい種類。
 * 止めた操作が実行されていないだけで、代わりの手段で目的を果たせていれば害が無いもの。
 * 外部への送信は、読み取りの curl も MCP の書き込みもここに入るが、どちらも止めた時点で何も起きていない。
 * それ以外は、要らなくなったと言われても本人に知らせる: PR の作成（成果物そのもの）、ベースへのマージ・デプロイ・課金・データ削除（取り返しがつかない）。
 * 迷ったら聞く側に倒す。足すときは理由をここに書く
 */
export const SUPPRESSIBLE_KINDS: readonly EscalationKind[] = ['external_send'];

export interface BlockedReport {
  /** 止めた操作の番号（1 始まり。止められたときに分身へ伝えた番号） */
  ref: number;
  purpose: string;
  instead?: string;
  needed: boolean;
  without?: string;
  recommend?: 'without' | 'owner_runs';
}

export interface BlockedItem {
  op: BlockedOperation;
  report?: BlockedReport;
}

export interface BlockedDecision {
  /** 本人に聞くもの */
  consult: BlockedItem[];
  /** 聞かずに済ませたもの（ステージのコメントと実行の記録に残す） */
  skipped: BlockedItem[];
}

const TEXT_MAX = 200;

/**
 * 分身の文章は外から来る信頼できない文字列。コメントにはそのまま書かず、1 行にして短く切り、秘密を伏せ、
 * 印（<!-- -->）や折りたたみ（<details>）を作れる「<」を全角にする。1 行なので、見出し・番号付きの行も作れない
 */
export function agentText(v: unknown, max = TEXT_MAX): string {
  if (typeof v !== 'string') return '';
  const chars = [
    ...redact(v)
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .replace(/</g, '＜')
      .replace(/\s+/g, ' ')
      .trim(),
  ];
  return chars.length > max
    ? `${chars.slice(0, max - 1).join('')}…`
    : chars.join('');
}

/** ステージの出力の blocked_actions を読む。形の崩れた項目は捨てる（捨てると「説明なし」になり、聞く側に倒れる） */
export function parseBlockedReports(v: unknown): BlockedReport[] {
  if (!Array.isArray(v)) return [];
  const reports: BlockedReport[] = [];
  for (const r of v as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object') continue;
    const purpose = agentText(r.purpose);
    if (
      !Number.isInteger(r.ref) ||
      (r.ref as number) < 1 ||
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
      ...(r.recommend === 'without' || r.recommend === 'owner_runs'
        ? { recommend: r.recommend }
        : {}),
    });
  }
  return reports;
}

/**
 * 止めた操作ごとに、聞くか済ませるかを決める。済ませてよいのは次の全部が揃うときだけ:
 * ステージが通常どおり進んだ（advance）、種類が SUPPRESSIBLE_KINDS、分身が「要らない」と報告した
 */
export function decideBlocked(
  blocked: BlockedOperation[],
  reports: BlockedReport[],
  outcome: string,
): BlockedDecision {
  const consult: BlockedItem[] = [];
  const skipped: BlockedItem[] = [];
  blocked.forEach((op, i) => {
    const report = reports.find((r) => r.ref === i + 1);
    const item: BlockedItem = { op, ...(report ? { report } : {}) };
    const skippable =
      outcome === 'advance' &&
      report?.needed === false &&
      SUPPRESSIBLE_KINDS.includes(op.kind);
    (skippable ? skipped : consult).push(item);
  });
  return { consult, skipped };
}

/** ステージのコメントに足す、聞かずに済ませた操作の注記。目印や見出しは作らない（分身の文章は agentText を通した 1 行） */
export function skippedNote(items: BlockedItem[]): string {
  return items
    .map(
      ({ op, report }) =>
        `- 止めた操作: ${describeBlocked(op.command, op.kind)}。目的: ${report?.purpose ?? ''}。代わりに: ${report?.instead ?? 'なし'}。この操作は実行していません。分身が「もう要らない」と報告したので、相談は出していません`,
    )
    .join('\n');
}
