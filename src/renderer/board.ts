import {
  KIND_NAME,
  STAGE_LABEL,
  type Stage,
  type Ticket,
  type TicketKind,
} from '../shared/types';

// ボード（ホーム画面）の列分けと、表示用の小さな純粋関数。

export const STAGES: { id: Stage; label: string }[] = (
  Object.keys(STAGE_LABEL) as Stage[]
).map((id) => ({ id, label: STAGE_LABEL[id] }));
export const stageLabel = (s: Stage): string =>
  STAGES.find((x) => x.id === s)?.label ?? s;

/** 調査は変更せず調べて報告するだけなので、ステージバーでは何をする段階かを動詞で言う（id は変えない） */
const INVESTIGATION_LABEL: Partial<Record<Stage, string>> = {
  problem: '調べる',
  report: '報告する',
};

/** ステージバーに出す手順。手順に無いステージにいるときは、順序で前のものだけを済みにする */
export function routeSteps(
  route: Stage[],
  current: Stage,
  kind?: TicketKind,
): { id: Stage; label: string; state: 'past' | 'current' | '' }[] {
  const order = (s: Stage) => STAGES.findIndex((x) => x.id === s);
  return route.map((id) => ({
    id,
    label:
      (kind === 'investigation' && INVESTIGATION_LABEL[id]) || stageLabel(id),
    state:
      id === current ? 'current' : order(id) < order(current) ? 'past' : '',
  }));
}

const STAGE_ID = new RegExp(
  `(?<![A-Za-z_])(${STAGES.map((s) => s.id).join('|')})(?![A-Za-z_])`,
  'g',
);

/** 実行の記録の文に出てくる英語のステージ名（core が書く）を、画面の言い方にする */
export const localizeStages = (text: string): string =>
  text.replace(STAGE_ID, (id) => stageLabel(id as Stage));

export type ColumnId =
  | 'yours'
  | 'thinking'
  | 'implementing'
  | 'reviewing'
  | 'done';

export interface BoardColumn {
  id: ColumnId;
  title: string;
  tickets: Ticket[];
}

const COLUMNS: { id: ColumnId; title: string; stages: Stage[] }[] = [
  { id: 'yours', title: 'あなたの番', stages: [] },
  {
    id: 'thinking',
    title: '検討中',
    stages: ['problem', 'solutions', 'selection'],
  },
  { id: 'implementing', title: '実装中', stages: ['implementation'] },
  { id: 'reviewing', title: 'レビュー・共有', stages: ['review', 'report'] },
  { id: 'done', title: '完了', stages: ['done'] },
];

/** 判断待ち（実行中のものは、ラベルが残っていても除く）を先頭の列に、残りはステージで分ける */
export function boardColumns(
  tickets: Ticket[],
  runningId: string | undefined,
): BoardColumn[] {
  const waiting = (t: Ticket) => t.needsHuman && t.id !== runningId;
  return COLUMNS.map((c) => ({
    id: c.id,
    title: c.title,
    tickets:
      c.id === 'yours'
        ? // 待たせている時間が長い（更新が古い）順。一覧の並びは更新が新しい順なので、ここで並べ直す
          tickets
            .filter(waiting)
            .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt))
        : tickets.filter((t) => !waiting(t) && c.stages.includes(t.stage)),
  }));
}

/** カードの最後の行。判断待ちは止まっている段階を言う。種類が未判定なら種類は省く */
export function cardStatusLine(
  t: Ticket,
  waiting: boolean,
  ciWaiting = false,
): string {
  const stage = `${stageLabel(t.stage)}${waiting ? 'で停止' : ciWaiting ? ' · CI の結果待ち' : ''}`;
  return t.kind ? `${KIND_NAME[t.kind]} · ${stage}` : stage;
}

/** 「12 分前」のような言い方。時計のずれで未来になっても「たった今」 */
export function agoLabel(iso: string, now: number = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!(minutes >= 1)) return 'たった今';
  if (minutes < 60) return `${minutes} 分前`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} 時間前`;
  return `${Math.floor(minutes / (60 * 24))} 日前`;
}

/** repo 名から決まる色相（0〜359）。同じ repo はいつも同じ色になる */
export function repoHue(repo: string): number {
  let h = 0;
  for (const c of repo) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 360;
}

/** owner を除いた repo の名前 */
export const repoName = (repo: string): string => repo.split('/')[1] ?? repo;

export interface RepoGroup {
  repo: string;
  active: Ticket[];
  /** 完了したもの、閉じたもの。左の一覧では畳む */
  done: Ticket[];
}

/** 左の一覧用。repo ごとに、一覧（更新が新しい順）に最初に出た順でまとめる */
export function groupByRepo(tickets: Ticket[]): RepoGroup[] {
  const finished = (t: Ticket) => t.stage === 'done' || t.state === 'closed';
  return [...new Set(tickets.map((t) => t.repo))].map((repo) => {
    const items = tickets.filter((t) => t.repo === repo);
    return {
      repo,
      active: items.filter((t) => !finished(t)),
      done: items.filter(finished),
    };
  });
}

const HEADLINE_RETRY_MS = 5 * 60_000;

/** 判断待ちの見出しを、いま読みに行くか。同じ更新日時のものは読み直さず、読めなかったものは 5 分あけて試す */
export function headlineDue(
  t: Ticket,
  loadedAt: string | undefined,
  failedAt: number | undefined,
  now: number,
): boolean {
  if (!t.needsHuman || loadedAt === t.updatedAt) return false;
  return failedAt === undefined || now - failedAt >= HEADLINE_RETRY_MS;
}
