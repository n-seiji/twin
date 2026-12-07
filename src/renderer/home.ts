import { askGroupOf, type AskGroup } from '../shared/ask-group';
import {
  STAGE_LABEL,
  type Stage,
  type Ticket,
  type TicketAsk,
  type TicketKind,
} from '../shared/types';

// ホーム画面の一覧分け、段階の棒の状態、表示用の小さな純粋関数。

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

/** 完了したもの、閉じたもの */
export const isFinished = (t: Ticket): boolean =>
  t.stage === 'done' || t.state === 'closed';

/** 本人の判断待ちか（実行中のものは、ラベルが残っていても除く） */
export const isWaiting = (t: Ticket, runningId: string | undefined): boolean =>
  t.needsHuman && t.id !== runningId && !isFinished(t);

/** ホームに出す順。title は組の見出し */
export const ASK_GROUPS: { id: AskGroup; title: string }[] = [
  { id: 'merge', title: 'マージの確認' },
  { id: 'permission', title: '許可の確認' },
  { id: 'stuck', title: '分身が進められない' },
];

export interface WaitingRow {
  ticket: Ticket;
  /** 相談の見出し。まだ読めていないか無いときは、チケットの題 */
  headline: string;
  /** おすすめの選択肢の文。無ければ undefined */
  recommended?: string;
  /** おすすめが分身の報告に基づくとき 'twin' */
  recommendedBy?: 'twin';
}

export interface HomeBoard {
  counts: { yours: number; running: number; done: number };
  /** 判断待ち。相談の種類ごと（ASK_GROUPS の順、空の組は無い）に、待たせている時間が長い（更新が古い）順 */
  yours: { group: AskGroup; title: string; rows: WaitingRow[] }[];
  /** 実行中。更新が新しい順 */
  running: Ticket[];
  /** 実行中でも判断待ちでもない、終わっていないもの。更新が新しい順 */
  stopped: Ticket[];
  /** 終わったもの。更新が新しい順 */
  done: Ticket[];
}

const updated = (t: Ticket) => Date.parse(t.updatedAt);

/**
 * ホームの一覧分け。判断待ち（実行中のものは、ラベルが残っていても除く）は相談の種類ごとにまとめ、
 * 残りは実行中、止まっているもの、終わったものに分ける
 */
export function homeBoard(
  tickets: Ticket[],
  runningId: string | undefined,
  askOf: (t: Ticket) => TicketAsk | undefined,
): HomeBoard {
  const waiting = (t: Ticket) => isWaiting(t, runningId);
  const newestFirst = (a: Ticket, b: Ticket) => updated(b) - updated(a);
  const rows = tickets
    .filter(waiting)
    .sort((a, b) => updated(a) - updated(b))
    .map((ticket) => {
      const ask = askOf(ticket);
      return {
        ticket,
        group: askGroupOf(ask?.reason),
        headline: ask?.headline || ticket.title,
        recommended: ask?.recommended,
        recommendedBy: ask?.recommendedBy,
      };
    });
  const rest = tickets.filter((t) => !waiting(t));
  const open = rest.filter((t) => !isFinished(t));
  const running = open.filter((t) => t.id === runningId);
  const done = rest.filter(isFinished).sort(newestFirst);
  return {
    counts: { yours: rows.length, running: running.length, done: done.length },
    yours: ASK_GROUPS.map(({ id, title }) => ({
      group: id,
      title,
      rows: rows
        .filter((r) => r.group === id)
        .map(({ ticket, headline, recommended, recommendedBy }) => ({
          ticket,
          headline,
          recommended,
          ...(recommendedBy ? { recommendedBy } : {}),
        })),
    })).filter((g) => g.rows.length),
    running: running.sort(newestFirst),
    stopped: open.filter((t) => t.id !== runningId).sort(newestFirst),
    done,
  };
}

export type TrackState =
  | 'done'
  | 'waiting'
  | 'running'
  | 'current'
  | 'upcoming'
  | 'skipped';

/** 行の段階の棒に出す 6 つ。完了は段階ではないので含めない */
const TRACK_STAGES = STAGES.filter((s) => s.id !== 'done');

/**
 * 段階の棒の 1 本ずつの状態。status は、いまの段階が本人の判断待ちか、実行中か、そのどちらでもないか。
 * 種類の手順（route）に無い段階は skipped。ただし、いまいる段階は手順に無くても skipped にしない
 */
export function stageTrack(
  t: Ticket,
  status: 'waiting' | 'running' | 'idle',
): { id: Stage; state: TrackState }[] {
  const order = (s: Stage) => STAGES.findIndex((x) => x.id === s);
  const finished = isFinished(t);
  return TRACK_STAGES.map(({ id }) => {
    let state: TrackState;
    if (!finished && id === t.stage)
      state =
        status === 'waiting'
          ? 'waiting'
          : status === 'running'
            ? 'running'
            : 'current';
    else if (!t.route.includes(id)) state = 'skipped';
    else if (finished || order(id) < order(t.stage)) state = 'done';
    else state = 'upcoming';
    return { id, state };
  });
}

/** いまの段階の名前。調査は変更せず調べて報告するだけなので、動詞で言う */
export const stageNow = (t: Ticket): string =>
  (t.kind === 'investigation' && INVESTIGATION_LABEL[t.stage]) ||
  stageLabel(t.stage);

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
  return [...new Set(tickets.map((t) => t.repo))].map((repo) => {
    const items = tickets.filter((t) => t.repo === repo);
    return {
      repo,
      active: items.filter((t) => !isFinished(t)),
      done: items.filter(isFinished),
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
  if (!t.needsHuman || isFinished(t) || loadedAt === t.updatedAt) return false;
  return failedAt === undefined || now - failedAt >= HEADLINE_RETRY_MS;
}
