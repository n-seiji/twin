import fs from 'node:fs';
import type { TwinHome } from './home';
import type { DiffFile, ReviewGroup } from '../shared/ticket-diff';

/**
 * レビュアーが書く review_groups: 「これらのファイルは、この理由で一緒に変わった」。
 * エージェントの文なので、形と長さは境界（parseReviewGroups）で確かめ、壊れていてもステージは失敗させず、落とすか切り詰める。
 * 公開の GitHub コメントにも、読み取り専用の相談の文脈（chat-context.ts）にも載せない。
 */

export const REVIEW_GROUP_LIMITS = {
  maxGroups: 20,
  titleChars: 40,
  summaryChars: 200,
  maxFilesPerGroup: 200,
  pathChars: 500,
} as const;

/** `state/review-groups.jsonl`（TWIN_HOME）の 1 行。⑤ のレビューごとに、レビューしたコミットとともに残す */
export interface ReviewGroupsRecord {
  ticket: string;
  commentId: number;
  head?: string;
  groups: ReviewGroup[];
}

const FILE = 'state/review-groups.jsonl';

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** 読むときの形の確認。ファイルは壊れうるので、形の合わない行は使わずに捨てる */
const isRecord = (v: unknown): v is ReviewGroupsRecord =>
  isObject(v) &&
  typeof v.ticket === 'string' &&
  typeof v.commentId === 'number' &&
  (v.head === undefined || typeof v.head === 'string') &&
  Array.isArray(v.groups);

/** あるレビューのグループと、そのレビューが見たコミット */
export interface StoredReviewGroups {
  head?: string;
  groups: ReviewGroup[];
}

/** そのチケットの、いちばん新しいレビューのグループ（見たコミットつき）。無ければ空。records は、ファイルの行そのまま（形は確かめる） */
export function latestReviewGroups(
  records: unknown[],
  ticket: string,
): StoredReviewGroups {
  const r = records.filter(isRecord).findLast((x) => x.ticket === ticket);
  return { head: r?.head, groups: parseReviewGroups(r?.groups) };
}

/**
 * チケットごとに、いちばん新しい 1 行だけを残して書く（読むのは「PR を見る」を開くたびに全体なので、増やし続けない）。
 * 書き換えの途中で壊れないよう、一時ファイルに書いてから置き換える
 */
export function saveReviewGroups(
  home: TwinHome,
  record: ReviewGroupsRecord,
): void {
  const kept = home
    .readJsonl<unknown>(FILE)
    .filter(isRecord)
    .filter((r) => r.ticket !== record.ticket);
  const tmp = home.file(`${FILE}.tmp`);
  fs.writeFileSync(
    tmp,
    [...kept, record].map((r) => JSON.stringify(r)).join('\n') + '\n',
    { mode: 0o600 },
  );
  fs.renameSync(tmp, home.file(FILE));
}

/** どのグループにも入らなかった変更ファイルの受け皿（最後に置く） */
export const OTHER_GROUP_TITLE = 'そのほか';
const OTHER_GROUP_SUMMARY = 'どのまとまりにも入らなかった変更です。';

const clip = (s: string, max: number): string => {
  const chars = [...s.trim()];
  return chars.length > max ? chars.slice(0, max).join('') : chars.join('');
};

const cleanPath = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const p = v.trim().replace(/^\.\//, '');
  return p !== '' && p.length <= REVIEW_GROUP_LIMITS.pathChars ? p : undefined;
};

function parseGroup(v: unknown): ReviewGroup | undefined {
  if (!isObject(v) || typeof v.title !== 'string' || !Array.isArray(v.files))
    return undefined;
  const title = clip(v.title, REVIEW_GROUP_LIMITS.titleChars);
  const files = [
    ...new Set(
      v.files.flatMap((f) => {
        const p = cleanPath(f);
        return p ? [p] : [];
      }),
    ),
  ].slice(0, REVIEW_GROUP_LIMITS.maxFilesPerGroup);
  if (!title || files.length === 0) return undefined;
  const summary =
    typeof v.summary === 'string'
      ? clip(v.summary, REVIEW_GROUP_LIMITS.summaryChars)
      : '';
  return { title, summary, files };
}

/** ステージの出力の review_groups。外から来るデータなので、使える要素だけを、上限に切り詰めて読む */
export function parseReviewGroups(v: unknown): ReviewGroup[] {
  if (!Array.isArray(v)) return [];
  return v
    .flatMap((g) => {
      const parsed = parseGroup(g);
      return parsed ? [parsed] : [];
    })
    .slice(0, REVIEW_GROUP_LIMITS.maxGroups);
}

/**
 * レビュアーのグループを、実際の差分に合わせる。
 * 差分にないファイルは落とし、中身が空になったグループも落とす。複数に書かれたファイルは最初のグループだけに残す。
 * どのグループにもない変更ファイルは、最後の「そのほか」に入れる。名前を変えたファイルは、旧パスで書かれていても新パスに結ぶ
 */
export function reconcileReviewGroups(
  groups: ReviewGroup[],
  files: DiffFile[],
): ReviewGroup[] {
  const byName = new Map<string, string>();
  for (const f of files) byName.set(f.path, f.path);
  for (const f of files)
    if (f.oldPath && !byName.has(f.oldPath)) byName.set(f.oldPath, f.path);

  const claimed = new Set<string>();
  const kept = groups.flatMap((g) => {
    const own = g.files.flatMap((name) => {
      const path = byName.get(name);
      if (path === undefined || claimed.has(path)) return [];
      claimed.add(path);
      return [path];
    });
    return own.length ? [{ ...g, files: own }] : [];
  });
  const rest = [...new Set(files.map((f) => f.path))].filter(
    (p) => !claimed.has(p),
  );
  return rest.length
    ? [
        ...kept,
        { title: OTHER_GROUP_TITLE, summary: OTHER_GROUP_SUMMARY, files: rest },
      ]
    : kept;
}
