import {
  KIND_NAME,
  STAGE_LABEL,
  type PullRequest,
  type Stage,
  type Ticket,
  type TicketComment,
} from '../shared/types';

/** 「ここまでの流れ」と、経緯タブの見出し。コメントの目印と PR だけから作る純粋な関数（Node に依存しない） */

const WORKING_STAGES: Stage[] = [
  'problem',
  'solutions',
  'selection',
  'implementation',
  'review',
  'report',
];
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
  triage: '仕分け',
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

export function summarizeJourney(
  t: Ticket,
  comments: TicketComment[],
  pullRequests: PullRequest[],
): string[] {
  const twin = comments.filter((c) => c.byTwin && c.marker);
  const markers = (kind: string) => twin.filter((c) => c.marker?.kind === kind);
  const lines: string[] = [];

  if (t.kind) {
    const skipped = WORKING_STAGES.filter((s) => !t.route.includes(s)).map(
      (s) => STAGE_LABEL[s],
    );
    lines.push(
      `種類: ${KIND_NAME[t.kind]}${skipped.length ? `（${skipped.join('と')}は省略）` : ''}`,
    );
  }
  const widened = markers('route').at(-1)?.marker?.attrs.kind;
  if (widened && widened in KIND_NAME)
    lines.push(
      `手順を「${KIND_NAME[widened as keyof typeof KIND_NAME]}」に広げた`,
    );

  const done = [
    ...new Set(
      markers('stage')
        .filter((c) => c.marker?.attrs.outcome === 'advance')
        .map((c) => c.marker?.attrs.stage)
        .filter(isStage),
    ),
  ];
  if (done.length)
    lines.push(`済んだ: ${done.map((s) => STAGE_LABEL[s]).join(' → ')}`);

  if (pullRequests.length)
    lines.push(
      `実装: ${pullRequests
        .map(
          (p) =>
            `PR #${p.number}（${PR_STATE[p.state]}、+${p.additions} −${p.deletions}）`,
        )
        .join('、')}${pullRequests.length === 1 ? 'を作成' : ''}`,
    );

  const verdicts = markers('review').map((c) => c.marker?.attrs.verdict);
  const count = (v: string) => verdicts.filter((x) => x === v).length;
  const reviews = [
    count('approve') ? `承認 ${count('approve')} 回` : '',
    count('revise') ? `要修正 ${count('revise')} 回` : '',
    count('reselect') ? `選び直し ${count('reselect')} 回` : '',
  ].filter(Boolean);
  if (reviews.length) lines.push(`AI レビュー: ${reviews.join('、')}`);

  const escalated = markers('escalation').at(-1);
  if (t.needsHuman && escalated)
    lines.push(
      `${STAGE_LABEL[t.stage]}中に停止: あなたの判断待ち（${clock(escalated.createdAt)}）`,
    );
  else if (t.stage === 'done') lines.push('完了: マージはあなたが行います');

  return lines.slice(0, MAX_LINES);
}
