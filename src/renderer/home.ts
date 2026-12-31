import type { AskGroup } from '../shared/ask-group';
import {
  DEFAULT_KINDS,
  kindName,
  reportsOnly,
  type KindDef,
} from '../shared/definitions';
import {
  STAGE_LABEL,
  type RunState,
  type Stage,
  type Ticket,
  type TicketKind,
} from '../shared/types';

import { answeredFor } from '../shared/answered';
import { isActive } from './run-state';

export interface ChatPosition {
  top: number;
  following: boolean;
}

export function createConsultPositions() {
  const saved = new Map<string, { key: string; position: ChatPosition }>();
  return {
    forConsult(id: string, key: string): ChatPosition {
      const last = saved.get(id);
      // 外した面に遅れて届く scroll で、今の面の位置を変えない。
      const position =
        last?.key === key ? { ...last.position } : { top: 0, following: false };
      saved.set(id, { key, position });
      return position;
    },
    retain(tickets: readonly Pick<Ticket, 'id'>[]) {
      const ids = new Set(tickets.map((t) => t.id));
      for (const id of saved.keys()) if (!ids.has(id)) saved.delete(id);
    },
  };
}

export function followChat(
  previous: ChatPosition,
  top: number,
  remaining: number,
): boolean {
  return remaining <= 1 || (previous.following && top >= previous.top);
}

export function chatScrollTarget({
  newConsult,
  newEntry,
  busy,
  following,
}: {
  newConsult: boolean;
  newEntry: boolean;
  busy: boolean;
  following: boolean;
}) {
  if (busy) return following ? 'bottom' : 'keep';
  if (newConsult) return 'consult';
  return newEntry ? 'bottom' : 'keep';
}

export { answeredFor };

// ホーム画面の一覧分け、段階の棒の状態、表示用の小さな純粋関数。

export const STAGES: { id: Stage; label: string }[] = (
  Object.keys(STAGE_LABEL) as Stage[]
).map((id) => ({ id, label: STAGE_LABEL[id] }));
export const stageLabel = (s: Stage): string =>
  STAGES.find((x) => x.id === s)?.label ?? s;

/**
 * 変更を作らない種類（changes: none）は、調べて報告するだけなので、何をする段階かを、見出しでは動詞、文の中では名詞で言う。
 * ① の名詞は、その種類の名前（「調査」など）。名前はここで 1 度だけ決める
 */
const REPORT_ONLY_STATION: Partial<
  Record<Stage, { verb: string; noun?: string }>
> = {
  problem: { verb: '調べる' },
  report: { verb: '報告する', noun: '報告' },
};

/** 段階の名前（見出しや一覧用。id は変えない） */
export const stationName = (
  s: Stage,
  kind?: TicketKind,
  kinds: readonly KindDef[] = DEFAULT_KINDS,
): string =>
  (reportsOnly(kinds, kind) && REPORT_ONLY_STATION[s]?.verb) || stageLabel(s);

/** 「いまは<段階>の段階で」のように文に入れるときの段階の名前 */
export const stationNoun = (
  s: Stage,
  kind?: TicketKind,
  kinds: readonly KindDef[] = DEFAULT_KINDS,
): string => {
  if (!reportsOnly(kinds, kind)) return stageLabel(s);
  const noun = REPORT_ONLY_STATION[s];
  if (!noun) return stageLabel(s);
  return noun.noun ?? kindName(kinds, kind);
};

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

/** 返答待ちのラベルがあり、実行中でも順番待ちでも終わってもいない（答え済みかは見ない） */
export const needsOwner = (t: Ticket, runState: RunState): boolean =>
  t.needsHuman && !isActive(runState, t.id) && !isFinished(t);

/** 本人の判断待ちか。実行中と順番待ちのもの、答えを投稿済みのもの（実行が始まっていない、または失われた）は、ラベルが残っていても除く */
export const isWaiting = (
  t: Ticket,
  runState: RunState,
  escalationId?: number,
): boolean => needsOwner(t, runState) && !answeredFor(t, escalationId);

/** ホームに出す順。title は組の見出し */
export const ASK_GROUPS: { id: AskGroup; title: string }[] = [
  { id: 'merge', title: 'マージの確認' },
  { id: 'permission', title: '許可の確認' },
  { id: 'stuck', title: '分身が進められない' },
];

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

/** いまの段階の名前 */
export const stageNow = (
  t: Ticket,
  kinds: readonly KindDef[] = DEFAULT_KINDS,
): string => stationName(t.stage, t.kind, kinds);

/** 「12 分前」のような言い方。時計のずれで未来になっても「たった今」 */
export function agoLabel(iso: string, now: number = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!(minutes >= 1)) return 'たった今';
  if (minutes < 60) return `${minutes} 分前`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} 時間前`;
  return `${Math.floor(minutes / (60 * 24))} 日前`;
}

/** owner を除いた repo の名前 */
export const repoName = (repo: string): string => repo.split('/')[1] ?? repo;
