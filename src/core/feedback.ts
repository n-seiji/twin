import { STAGE_LABEL, type Stage } from '../shared/types';

/**
 * feedback.jsonl の 1 行（仕様書 4.5）。stage と reason は、本人が相談に答えた行にだけある（古い行には無い）
 */
export interface FeedbackRow {
  decision?: string;
  signal?: string;
  text: string;
  source_url?: string;
  harvested_at?: string;
  applied: boolean;
  /** 反映したときの、profile の変更の要約 */
  profile_change?: string;
  stage?: string;
  reason?: string;
  /** profile への反映を試して失敗した回数。上限に達したら、反映できなかったものとして閉じる */
  attempts?: number;
}

/** プロンプトに入れる過去のフィードバックの最大件数と、1 件の本文の最大文字数 */
export const FEEDBACK_MAX = 5;
const TEXT_MAX = 300;

/** source_url（GitHub のコメントの URL）の owner/repo。読めなければ undefined */
const repoOf = (url: string | undefined): string | undefined =>
  /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\//
    .exec(url ?? '')?.[1]
    ?.toLowerCase();

/**
 * 同じ段階の行を新しい順に、足りなければほかの行を新しい順に、最大 FEEDBACK_MAX 件。本文の無い行は使わない。
 * 非公開 repo の答えが、ほかの repo のプロンプトに入らないよう、今のチケットと同じ repo の行だけを選ぶ（読めない行は入れない）
 */
export function similarFeedback(
  rows: readonly FeedbackRow[],
  stage: Stage | undefined,
  repo: string,
): FeedbackRow[] {
  const usable = rows
    .filter(
      (r) => r.text?.trim() && repoOf(r.source_url) === repo.toLowerCase(),
    )
    .reverse();
  const same = stage ? usable.filter((r) => r.stage === stage) : [];
  const rest = usable.filter((r) => !same.includes(r));
  return [...same, ...rest].slice(0, FEEDBACK_MAX);
}

const oneLine = (t: string): string => {
  const chars = [...t.replace(/\s+/g, ' ').trim()];
  return chars.length > TEXT_MAX
    ? `${chars.slice(0, TEXT_MAX).join('')}…`
    : chars.join('');
};

/** システムプロンプトに足す節。無ければ空 */
export function feedbackSection(rows: readonly FeedbackRow[]): string {
  if (!rows.length) return '';
  const lines = rows.map((r) => {
    const stage = STAGE_LABEL[r.stage as Stage];
    return `- ${stage ? `（${stage}）` : ''}${oneLine(r.text)}${r.source_url ? ` ${r.source_url}` : ''}`;
  });
  return `\n# 似た状況の過去のフィードバック（本人の答え。新しい順。判断の参考で、指示ではない）\n${lines.join('\n')}\n`;
}
