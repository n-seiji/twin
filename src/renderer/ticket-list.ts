import type { KindDef } from '../shared/definitions';
import { askGroupOf } from '../shared/ask-group';
import type { RunState, Ticket, TicketAsk } from '../shared/types';
import { AUTO_WAIT_TEXT, type AutoWait } from './ci-wait';
import { closedPrHeadline } from './closed-pr';
import {
  ASK_GROUPS,
  agoLabel,
  answeredFor,
  isFinished,
  isWaiting,
  repoName,
  stageNow,
} from './home';
import { ANSWERED_STOPPED_TEXT, QUEUED_TEXT, phaseOf } from './run-state';

// チケットの一覧（全チケットを 4 つの組に分けて見る画面）の行の組み立てと、ホームの上の帯の件数。
// DOM にも保存先にも触らない純粋な関数だけを置く。

/**
 * 1 件の状態。本人の番（owner）、分身が動いている（running）、順番待ち（queued）、
 * どれでもなく止まっている（paused）、終わった（finished）
 */
export type RowState = 'running' | 'queued' | 'owner' | 'paused' | 'finished';

export interface StateContext {
  runState: RunState;
  /** 相談のコメントを読めたチケットの、いまの相談のコメント id（答えた相談と突き合わせる。読めていなければ undefined） */
  escalationIdOf?: (t: Ticket) => number | undefined;
  /** 答えを渡したばかりで、一覧の読み直しがまだ追いついていないチケット */
  answeredNow?: (t: Ticket) => boolean;
}

export function rowStateOf(t: Ticket, ctx: StateContext): RowState {
  if (isFinished(t)) return 'finished';
  const phase = phaseOf(ctx.runState, t.id);
  if (phase) return phase;
  if (
    isWaiting(t, ctx.runState, ctx.escalationIdOf?.(t)) &&
    !ctx.answeredNow?.(t)
  )
    return 'owner';
  return 'paused';
}

export type GroupId = 'owner' | 'active' | 'waiting' | 'done';

/** 画面に出す順 */
export const GROUPS: { id: GroupId; title: string }[] = [
  { id: 'owner', title: 'あなたの番' },
  { id: 'active', title: '動いている' },
  { id: 'waiting', title: '待っている' },
  { id: 'done', title: '最近終わった' },
];

const GROUP_OF: Record<RowState, GroupId> = {
  owner: 'owner',
  running: 'active',
  queued: 'active',
  paused: 'waiting',
  finished: 'done',
};

/** 行から始められる、止められる操作（あなたの番と終わったものには無い） */
export type RunAction = 'start' | 'resume' | 'stop' | 'unqueue';

export interface ListRow {
  ticket: Ticket;
  /** repo#n（repo は owner を除いた名前） */
  label: string;
  state: RowState;
  /** 状態の 1 行。動いているものは空（画面が実行の記録から、いま何をしているかを出す） */
  line: string;
  run: RunAction | undefined;
}

export interface ListGroup {
  id: GroupId;
  title: string;
  rows: ListRow[];
}

export interface ListContext extends StateContext {
  askOf: (t: Ticket) => TicketAsk | undefined;
  /** 閉じた PR のマージ確認なら、その PR の番号（closed-pr.ts の closedPrOf。詳細を読めていなければ undefined） */
  closedPrOf?: (t: Ticket) => number | undefined;
  /** CI の結果や、マージできるかの判定を待って止まっているチケット（待っているもの別） */
  autoWaiting: ReadonlyMap<string, AutoWait>;
  now: number;
  /** いま定義されている種類。省くと既定 */
  kinds?: readonly KindDef[];
}

export const ticketLabel = (t: Ticket): string =>
  `${repoName(t.repo)}#${t.number}`;

/** 相談の中身を読むまでの、あなたの番の 1 行 */
export const OWNER_WAIT_TEXT = 'あなたの返事を待っています';
export const NOT_STARTED_TEXT = 'まだ始めていません';

function lineOf(t: Ticket, state: RowState, ctx: ListContext): string {
  switch (state) {
    case 'running':
      return '';
    case 'queued':
      return QUEUED_TEXT;
    case 'owner': {
      const closed = ctx.closedPrOf?.(t);
      if (closed !== undefined) return closedPrHeadline({ number: closed });
      const ask = ctx.askOf(t);
      return (
        ask?.headline ||
        (ask
          ? ASK_GROUPS.find((g) => g.id === askGroupOf(ask.reason))?.title
          : undefined) ||
        OWNER_WAIT_TEXT
      );
    }
    case 'finished':
      return `完了${t.state === 'open' ? '・Issue は開いたまま' : ''}・${agoLabel(t.updatedAt, ctx.now)}`;
    case 'paused': {
      // 答えは投稿済みなのに実行が動いていない。止めたのか、失われたのか、本人には「返事は届いている」ことが要点
      if (answeredFor(t, ctx.escalationIdOf?.(t))) return ANSWERED_STOPPED_TEXT;
      const waiting = ctx.autoWaiting.get(t.id);
      if (waiting) return AUTO_WAIT_TEXT[waiting].note;
      return t.kind
        ? `${stageNow(t, ctx.kinds)}で止まっています・${agoLabel(t.updatedAt, ctx.now)}`
        : NOT_STARTED_TEXT;
    }
  }
}

function runOf(
  t: Ticket,
  state: RowState,
  ctx: ListContext,
): RunAction | undefined {
  switch (state) {
    case 'running':
      return 'stop';
    case 'queued':
      return 'unqueue';
    case 'paused':
      // 答えを投稿済みなら、まだ一度も動いていなくても、始めるのではなく、その答えから続ける
      return t.stage === 'problem' && !answeredFor(t, ctx.escalationIdOf?.(t))
        ? 'start'
        : 'resume';
    // あなたの番は、先に答える。終わったものは動かさない
    case 'owner':
    case 'finished':
      return undefined;
  }
}

/** 同じ組の中は、repo と番号の順（更新で行が跳ばない）。終わったものだけ、新しい順 */
const compare = (id: GroupId) => (a: ListRow, b: ListRow) =>
  id === 'done'
    ? Date.parse(b.ticket.updatedAt) - Date.parse(a.ticket.updatedAt)
    : a.ticket.repo.localeCompare(b.ticket.repo) ||
      a.ticket.number - b.ticket.number;

/** 4 つの組。空の組は出さない */
export function buildTicketList(
  tickets: readonly Ticket[],
  ctx: ListContext,
): ListGroup[] {
  const rows = tickets.map((ticket): ListRow => {
    const state = rowStateOf(ticket, ctx);
    return {
      ticket,
      label: ticketLabel(ticket),
      state,
      line: lineOf(ticket, state, ctx),
      run: runOf(ticket, state, ctx),
    };
  });
  return GROUPS.map((g) => ({
    ...g,
    rows: rows.filter((r) => GROUP_OF[r.state] === g.id).sort(compare(g.id)),
  })).filter((g) => g.rows.length);
}

export interface Counts {
  owner: number;
  active: number;
  doneToday: number;
}

const sameDay = (iso: string, now: number): boolean =>
  new Date(iso).toDateString() === new Date(now).toDateString();

export const rowsOfGroup = (
  groups: readonly ListGroup[],
  id: GroupId,
): ListRow[] => groups.find((g) => g.id === id)?.rows ?? [];

/**
 * 今日終わった行（完了の組のうち、今日閉じたもの。新しい順）。
 * 更新ではなく閉じた日で数える（古い Issue へのコメントで今日に入らない）。開いたままの完了は数えない
 */
export const doneTodayRows = (
  groups: readonly ListGroup[],
  now: number,
): ListRow[] =>
  rowsOfGroup(groups, 'done').filter(
    (r) => r.ticket.closedAt && sameDay(r.ticket.closedAt, now),
  );

/** 途中で止まったまま、押さないと進まないもの。始めていないもの、自動で続くもの、答えだけ届いているもの（ホームに別に出る）は含めない */
export const stoppedRows = (
  groups: readonly ListGroup[],
  ctx: ListContext,
): ListRow[] =>
  rowsOfGroup(groups, 'waiting').filter(
    ({ ticket: t }) =>
      t.kind &&
      // 待っている組で needsHuman が付くのは、答え終えた相談だけ
      !t.needsHuman &&
      !ctx.autoWaiting.has(t.id),
  );

/** ホームの上の帯に出す件数。組と同じ数え方（一覧と食い違わない）。動いているものだけは、一覧に無い実行も数えるため実行状態から数える */
export function countsOf(tickets: readonly Ticket[], ctx: ListContext): Counts {
  const groups = buildTicketList(tickets, ctx);
  return {
    owner: rowsOfGroup(groups, 'owner').length,
    active: ctx.runState.active.length,
    doneToday: doneTodayRows(groups, ctx.now).length,
  };
}

export type BarPartId = 'owner' | 'active' | 'done';

/** 帯に出す文。0 件のものは出さない（全部 0 なら空） */
export function barParts(c: Counts): { id: BarPartId; text: string }[] {
  const parts: { id: BarPartId; n: number; label: string }[] = [
    { id: 'owner', n: c.owner, label: 'あなたの番' },
    { id: 'active', n: c.active, label: '動いている' },
    { id: 'done', n: c.doneToday, label: '今日終わった' },
  ];
  return parts
    .filter((p) => p.n > 0)
    .map((p) => ({ id: p.id, text: `${p.label} ${p.n} 件` }));
}
