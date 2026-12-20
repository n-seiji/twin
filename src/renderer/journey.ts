import {
  DEFAULT_KINDS,
  findKind,
  kindName,
  reportsOnly,
  type KindDef,
} from '../shared/definitions';
import {
  STAGE_LABEL,
  type PullRequest,
  type Stage,
  type Ticket,
  type TicketComment,
  type TicketKind,
} from '../shared/types';
import { askGroupOf } from '../shared/ask-group';
import { escalationHeadline } from './escalation-view';
import { answeredFor } from './home';

/** 「ここまでの流れ」と、経緯タブの見出し。コメントの目印と PR だけから作る純粋な関数（Node に依存しない） */

const PR_STATE: Record<PullRequest['state'], string> = {
  draft: '下書き',
  open: '開いている',
  merged: 'マージ済み',
  closed: 'クローズ',
};
const KIND_LABEL: Record<string, string> = {
  decision: '判断',
  review: 'AI レビュー',
  escalation: '相談',
  triage: '振り分け',
  route: '経路の変更',
  conflict: 'コンフリクトの解消',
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

const kindIntro = (kinds: readonly KindDef[], kind: TicketKind): string =>
  `${kindName(kinds, kind)}として受けた${
    reportsOnly(kinds, kind) ? '（コードは変えず、報告だけする）' : ''
  }`;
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
  kinds: readonly KindDef[] = DEFAULT_KINDS,
): string[] {
  const twin = comments.filter((c) => c.byTwin && c.marker);
  const markers = (kind: string) => twin.filter((c) => c.marker?.kind === kind);
  const lines: string[] = [];

  if (t.kind) lines.push(kindIntro(kinds, t.kind));
  const widened = markers('route').at(-1)?.marker?.attrs.kind;
  if (widened && findKind(kinds, widened))
    lines.push(`種類を「${kindName(kinds, widened)}」に広げた`);

  if (pullRequests.length)
    lines.push(
      `実装: ${pullRequests
        .map(
          (p) =>
            `PR #${p.number}（${PR_STATE[p.state]}、+${p.additions} −${p.deletions}）`,
        )
        .join('、')}${pullRequests.length === 1 ? 'を作成' : ''}`,
    );

  if (markers('conflict').length)
    lines.push('PR のコンフリクトを、分身が自分で直しに戻った');

  const reported = markers('stage').some(
    (c) =>
      c.marker?.attrs.stage === 'report' &&
      c.marker.attrs.outcome === 'advance',
  );
  if (reportsOnly(kinds, t.kind) && reported)
    lines.push(`${kindName(kinds, t.kind)}の報告を Issue にコメントした`);

  const verdicts = markers('review')
    .map((c) => VERDICT_LABEL[c.marker?.attrs.verdict ?? ''])
    .filter(Boolean);
  if (verdicts.length) lines.push(`AI レビュー: ${verdicts.join(' → ')}`);

  const escalated = markers('escalation').at(-1);
  const merged = markers('merged').at(-1);
  // 「マージ待ち」「CI を待っている」「完了」は、頭の「いまの状況」の文（ticket-status.ts）が言うので、ここには並べない
  if (t.needsHuman && !answeredFor(t, escalated?.id) && escalated) {
    // マージの確認は、頭の文が「聞いているのは、マージしてよいかです」と言う
    if (askGroupOf(escalated.marker?.attrs.reason) !== 'merge') {
      const headline = escalationHeadline([escalated]);
      lines.push(
        `${STAGE_LABEL[t.stage]}で止まっています${headline ? `: ${headline}` : ''}（${clock(escalated.createdAt)} から待っています）`,
      );
    }
  } else if (merged)
    lines.push(`マージ: PR #${merged.marker?.attrs.pr} をマージしました`);

  return lines.slice(0, MAX_LINES);
}
