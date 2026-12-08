import {
  KIND_NAME,
  STAGE_LABEL,
  type PullRequest,
  type Stage,
  type Ticket,
  type TicketComment,
  type TicketKind,
} from '../shared/types';
import { askGroupOf } from '../shared/ask-group';
import { escalationHeadline } from './escalation-view';

/** 「ここまでの流れ」と、経緯タブの見出し。コメントの目印と PR だけから作る純粋な関数（Node に依存しない） */

const PR_STATE: Record<PullRequest['state'], string> = {
  draft: '下書き',
  open: 'レビュー待ち',
  merged: 'マージ済み',
  closed: 'クローズ',
};
const KIND_LABEL: Record<string, string> = {
  decision: '判断',
  review: 'AI レビュー',
  escalation: '相談',
  triage: '振り分け',
  route: '経路の変更',
};
const MAX_LINES = 6;

const isStage = (v: string | undefined): v is Stage =>
  v !== undefined && v in STAGE_LABEL;

/** 「12/7 0:16」 */
export function shortTime(iso: string): string {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const clock = (iso: string) => shortTime(iso).split(' ')[1];

/** 経緯タブのコメントの見出し。分身は「分身 · 課題」のように種類（ステージ）を日本語で添える */
export function commentAuthorLabel(c: TicketComment): string {
  if (!c.byTwin) return `@${c.author}`;
  const kind = c.marker?.kind;
  const stage = c.marker?.attrs.stage;
  const label =
    kind === 'stage' && isStage(stage)
      ? STAGE_LABEL[stage]
      : KIND_LABEL[kind ?? ''];
  return label ? `分身 · ${label}` : '分身';
}

const KIND_INTRO: Record<TicketKind, string> = {
  feature: '機能として受けた',
  bug: 'バグとして受けた',
  docs: '記載の修正として受けた',
  investigation: '調査として受けた（コードは変えず、報告だけする）',
};
export const VERDICT_LABEL: Record<string, string> = {
  approve: '承認',
  revise: '要修正',
  reselect: '選び直し',
  escalate: '本人に確認',
};

/** 「ここまでの流れ」。分身がしたことを、時系列で短い言葉にする（内部のステージ名や省いた段階は並べない） */
export function summarizeJourney(
  t: Ticket,
  comments: TicketComment[],
  pullRequests: PullRequest[],
  /** 直近の実行が CI の結果待ちで終わったか。Issue には残らないので、アプリが覚えているものを渡す */
  ciWaiting = false,
): string[] {
  const twin = comments.filter((c) => c.byTwin && c.marker);
  const markers = (kind: string) => twin.filter((c) => c.marker?.kind === kind);
  const lines: string[] = [];

  if (t.kind) lines.push(KIND_INTRO[t.kind]);
  const widened = markers('route').at(-1)?.marker?.attrs.kind;
  if (widened && widened in KIND_NAME)
    lines.push(`種類を「${KIND_NAME[widened as TicketKind]}」に広げた`);

  if (pullRequests.length)
    lines.push(
      `実装: ${pullRequests
        .map(
          (p) =>
            `PR #${p.number}（${PR_STATE[p.state]}、+${p.additions} −${p.deletions}）`,
        )
        .join('、')}${pullRequests.length === 1 ? 'を作成' : ''}`,
    );

  const reported = markers('stage').some(
    (c) =>
      c.marker?.attrs.stage === 'report' &&
      c.marker.attrs.outcome === 'advance',
  );
  if (t.kind === 'investigation' && reported)
    lines.push('調査の報告を Issue にコメントした');

  const verdicts = markers('review')
    .map((c) => VERDICT_LABEL[c.marker?.attrs.verdict ?? ''])
    .filter(Boolean);
  if (verdicts.length) lines.push(`AI レビュー: ${verdicts.join(' → ')}`);

  const escalated = markers('escalation').at(-1);
  const merged = markers('merged').at(-1);
  if (t.needsHuman && askGroupOf(escalated?.marker?.attrs.reason) === 'merge')
    lines.push('マージ待ち: あなたの判断待ち');
  else if (t.needsHuman && escalated) {
    const headline = escalationHeadline([escalated]);
    lines.push(
      `${STAGE_LABEL[t.stage]}で止まっています${headline ? `: ${headline}` : ''}（${clock(escalated.createdAt)} から待っています）`,
    );
  } else if (ciWaiting && !merged)
    lines.push('マージ待ち: CI の結果を待っています');
  else if (merged)
    lines.push(`マージ: PR #${merged.marker?.attrs.pr} をマージしました`);
  else if (t.stage === 'done') lines.push('完了');

  return lines.slice(0, MAX_LINES);
}
