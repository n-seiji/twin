import type { TicketComment } from '../shared/types';
import type { ApprovalRecord } from './landing';
import { sanitizeLine } from './public-text';

/**
 * 仕様の段階の成果（受け入れ基準とタスク）。エージェントが書く文なので、境界（parseSpec）で形と文字を確かめ、
 * 確かめたあとの値だけを Issue に書き、読み戻す。Issue のコメントが正本で、状態ファイルは持たない（7.5）
 */

export interface AcceptanceCriterion {
  id: string;
  condition: string;
  verification: string;
}

export interface SpecTask {
  id: string;
  description: string;
  /** 満たす受け入れ基準の ID */
  criteria: string[];
}

export interface Spec {
  acceptance_criteria: AcceptanceCriterion[];
  tasks: SpecTask[];
}

export type AcceptanceResult = 'met' | 'not_met' | 'unverifiable';

export interface AcceptanceRow {
  id: string;
  result: AcceptanceResult;
  evidence: string;
}

/**
 * 個数の上限。specDetail は URL エンコードで日本語 1 字が 9 字になり、GitHub のコメントの上限（65536 字）を超えうる。
 * 超えた分を黙って切り捨てると、本人が承認した仕様と、実装が従う仕様がずれるので、段階を失敗にする
 */
export const SPEC_MAX_CRITERIA = 15;
export const SPEC_MAX_TASKS = 30;
/** 表と読み戻し用の行を合わせた長さの上限。個数の上限だけでは、1 項目が長いと GitHub の上限を超える。見出しと印の分を残す */
export const SPEC_MAX_CHARS = 60_000;

const AC_ID = /^AC-\d+$/;
const LINE_MAX = 400;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const text = (v: unknown, repo?: string): string =>
  typeof v === 'string' ? sanitizeLine(v, { repo, max: LINE_MAX }).trim() : '';

const plain = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * 壊れた要素は落とす。受け入れ基準が 1 つも残らなければ undefined（段階は失敗にする）。
 * タスクは、存在しない受け入れ基準を指すものを落とす（指す先が無いタスクは、何を満たすのか決められない）
 */
export function parseSpec(
  out: { acceptance_criteria?: unknown; tasks?: unknown },
  repo?: string,
): Spec | undefined {
  return shapeSpec(out, (v) => text(v, repo));
}

/** 上限を超えていれば、その理由（上限と実際の数）。超えていなければ undefined */
export function specOverLimit(spec: Spec): string | undefined {
  const ac = spec.acceptance_criteria.length;
  if (ac > SPEC_MAX_CRITERIA)
    return `受け入れ基準が上限（${SPEC_MAX_CRITERIA} 個）を超えています（${ac} 個）`;
  const tasks = spec.tasks.length;
  if (tasks > SPEC_MAX_TASKS)
    return `タスクが上限（${SPEC_MAX_TASKS} 個）を超えています（${tasks} 個）`;
  const chars = specSections(spec).length + specDetail(spec).length;
  if (chars > SPEC_MAX_CHARS)
    return `仕様のコメントが長すぎます（${chars} 字。上限 ${SPEC_MAX_CHARS} 字）`;
  return undefined;
}

/** clean は 1 文の整え方。エージェントの文は無害化し、Issue から読み戻す文（無害化の済んだもの）は、もう一度かけない */
function shapeSpec(
  out: { acceptance_criteria?: unknown; tasks?: unknown },
  clean: (v: unknown) => string,
): Spec | undefined {
  const seen = new Set<string>();
  const acceptance_criteria = (
    Array.isArray(out.acceptance_criteria) ? out.acceptance_criteria : []
  ).flatMap((raw): AcceptanceCriterion[] => {
    if (!isObject(raw)) return [];
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    const condition = clean(raw.condition);
    const verification = clean(raw.verification);
    if (!AC_ID.test(id) || seen.has(id) || !condition || !verification)
      return [];
    seen.add(id);
    return [{ id, condition, verification }];
  });
  if (!acceptance_criteria.length) return undefined;
  const tasks = (Array.isArray(out.tasks) ? out.tasks : []).flatMap(
    (raw): SpecTask[] => {
      if (!isObject(raw)) return [];
      const id = clean(raw.id);
      const description = clean(raw.description);
      const criteria = Array.isArray(raw.criteria)
        ? raw.criteria.filter((c): c is string => typeof c === 'string')
        : [];
      if (
        !id ||
        !description ||
        !criteria.length ||
        !criteria.every((c) => seen.has(c))
      )
        return [];
      return [{ id, description, criteria }];
    },
  );
  return { acceptance_criteria, tasks };
}

const cell = (t: string): string => t.replace(/\|/g, '\\|');

export const ACCEPTANCE_HEADING = '#### 受け入れ基準';
export const TASKS_HEADING = '#### タスク';
export const COLLATION_HEADING = '#### 受け入れ基準の照合';

/** 人が読む表。分身が読み戻す正本は specDetail の 1 行 */
export function specSections(spec: Spec): string {
  const ac = spec.acceptance_criteria
    .map((a) => `| ${a.id} | ${cell(a.condition)} | ${cell(a.verification)} |`)
    .join('\n');
  const tasks = spec.tasks
    .map(
      (t) =>
        `| ${cell(t.id)} | ${cell(t.description)} | ${t.criteria.join(', ')} |`,
    )
    .join('\n');
  return `${ACCEPTANCE_HEADING}\n| ID | 条件 | 確かめ方 |\n| --- | --- | --- |\n${ac}\n\n${TASKS_HEADING}\n| ID | 内容 | 満たす基準 |\n| --- | --- | --- |\n${tasks}`;
}

/** URL エンコードして、--> などで印が切れないようにする（review-detail と同じ方式） */
export const specDetail = (spec: Spec): string =>
  `<!-- twin:spec-detail ${encodeURIComponent(JSON.stringify(spec))} -->`;

/** 仕様のコメントから、印の隣の JSON を読み戻す。読み戻す値も、境界で形を確かめ直す */
export function readSpec(body: string): Spec | undefined {
  const m = /^<!-- twin:spec-detail (\S+) -->$/m.exec(body);
  if (!m) return undefined;
  try {
    return shapeSpec(
      JSON.parse(decodeURIComponent(m[1] as string)) as Record<string, unknown>,
      plain,
    );
  } catch {
    return undefined;
  }
}

const RESULT_LABEL: Record<AcceptanceResult, string> = {
  met: '満たす',
  not_met: '満たさない',
  unverifiable: '確かめられない',
};

/**
 * 受け入れ基準ごとの照合の表。rows は parseAcceptance を通したもの（根拠は、そこで 1 行にして無害化済み）。
 * ここでもう一度無害化すると `&` が `&amp;amp;` になるので、表の区切りの `|` だけ escape する
 */
export function collationTable(
  spec: Spec,
  rows: readonly AcceptanceRow[],
): string {
  const lines = spec.acceptance_criteria.map((a) => {
    const r = rows.find((x) => x.id === a.id);
    return `| ${a.id} | ${cell(a.condition)} | ${r ? RESULT_LABEL[r.result] : '判定なし'} | ${cell(r?.evidence ?? '')} |`;
  });
  return `${COLLATION_HEADING}\n| ID | 条件 | 判定 | 根拠 |\n| --- | --- | --- | --- |\n${lines.join('\n')}`;
}

/** レビューのコメントから、照合の表を取り出す（結果共有に添える） */
export function readCollation(body: string): string | undefined {
  const at = body.indexOf(`\n${COLLATION_HEADING}\n`);
  if (at < 0) return undefined;
  const rest = body.slice(at + 1);
  const end = rest.search(/\n\n(?:#### |<sub>)/);
  return (end < 0 ? rest : rest.slice(0, end)).trim();
}

/** 照合の結果を読む。壊れた要素は落とす。外から来るデータなので、判定の語は決まったものだけ */
export function parseAcceptance(raw: unknown, repo?: string): AcceptanceRow[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r): AcceptanceRow[] => {
    if (!isObject(r) || typeof r.id !== 'string') return [];
    if (
      r.result !== 'met' &&
      r.result !== 'not_met' &&
      r.result !== 'unverifiable'
    )
      return [];
    return [
      { id: r.id.trim(), result: r.result, evidence: text(r.evidence, repo) },
    ];
  });
}

/**
 * 照合の結果から、戻す理由になる基準の ID。満たさない、または判定から欠けているもの。
 * 確かめられないものは、未達とは分ける（結果共有で、本人が確かめる手順を書く）
 */
export function unmetCriteria(
  spec: Spec,
  rows: readonly AcceptanceRow[],
): string[] {
  return spec.acceptance_criteria
    .filter((a) => {
      const r = rows.find((x) => x.id === a.id);
      return !r || r.result === 'not_met';
    })
    .map((a) => a.id);
}

/**
 * 承認された仕様。「最新の仕様のコメントで、その後に solutions・selection・spec の段階の印が無く、
 * AI レビューの approve があるか、本人がアプリで『承認する』を選んだ返答（humanApproval）が、そのコメントより後にあるもの」。
 * AI レビューの印は本人のアカウントで誰でも（エージェントも）書けるので、⑤ の承認と同じく、
 * 分身の本体が残した承認の記録（approvals）に、同じコメント・gate・verdict の行があるものだけを認める。
 * ② に戻って選び直したあとは、新しい solutions・selection の印が後に来るので、古い承認は自然に無効になる。
 * comments は本人（owner）のコメントだけ
 */
export function approvedSpec(
  comments: TicketComment[],
  owner: string,
  approvals: readonly ApprovalRecord[],
  ticket: string,
  humanApproval?: TicketComment,
): { spec: Spec; commentId: number } | undefined {
  const at = comments.findLastIndex(
    (c) =>
      c.author === owner &&
      c.marker?.kind === 'stage' &&
      ['solutions', 'selection', 'spec'].includes(c.marker.attrs.stage ?? ''),
  );
  const last = comments[at];
  if (!last || last.marker?.attrs.stage !== 'spec') return undefined;
  const after = comments.slice(at + 1);
  const approved =
    after.some(
      (c) =>
        c.author === owner &&
        c.marker?.kind === 'review' &&
        c.marker.attrs.gate === 'spec' &&
        c.marker.attrs.verdict === 'approve' &&
        approvals.some(
          (r) =>
            r.ticket === ticket &&
            r.commentId === c.id &&
            r.gate === 'spec' &&
            r.verdict === 'approve',
        ),
    ) ||
    (humanApproval !== undefined &&
      after.some((c) => c.id === humanApproval.id));
  const spec = readSpec(last.body);
  return approved && spec ? { spec, commentId: last.id } : undefined;
}
