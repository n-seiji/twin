import { askGroupOf } from '../shared/ask-group';
import { DEFAULT_KINDS, kindName, type KindDef } from '../shared/definitions';
import {
  QUADRANT_LABEL,
  QUADRANT_ORDER,
  groupByQuadrant,
} from '../shared/priority';
import {
  type RunState,
  type Stage,
  type Ticket,
  type TicketAsk,
  type TicketKind,
} from '../shared/types';
import {
  ASK_GROUPS,
  STAGES,
  agoLabel,
  answeredFor,
  isFinished,
  isWaiting,
  repoName,
  stageNow,
} from './home';
import { AUTO_WAIT_TEXT, type AutoWait } from './ci-wait';
import { ANSWERED_STOPPED_TEXT, QUEUED_TEXT, phaseOf } from './run-state';

// ダイヤ（全チケットを路線図で見る画面）の行の組み立て。DOM にも保存先にも触らない純粋な関数だけを置く。
// 行ごとの手順は、チケットが持つ route（WORKFLOW.md の種類ごとの手順。repo ごとに違いうる）をそのまま使う。

/**
 * 駅の印。済み（小さな塗りの丸）、動いている（輪）、判断待ち（朱の四角）、関所待ち（朱の二本線）、中空（まだ）。
 * paused は、いまの駅にいるが、動いてもいないし本人を待ってもいない（止まった、失敗した、CI 待ち、まだ始めていない）。
 * 動いている印や朱を使うと、いま動いている、本人の番だ、と読めてしまうので、灰の丸にする
 */
export type Mark =
  | 'passed'
  | 'working'
  | 'judgement'
  | 'gate'
  | 'paused'
  | 'todo';

export type RowState =
  | 'running'
  /** 順番待ち。返答は送り済みで、動いてはいない */
  | 'queued'
  | 'judgement'
  | 'gate'
  | 'paused'
  | 'finished';

export interface Cell {
  stage: Stage;
  /** 手順にある駅だけ。無い駅は undefined */
  mark?: Mark;
  /** 手順に無い駅で、手順の途中にあるので線だけ通す */
  line: boolean;
  /** 手順の最初と最後の駅（そこから外には線を引かない） */
  first: boolean;
  last: boolean;
  /** 駅の左と右の線を、済みの色にするか */
  inkLeft: boolean;
  inkRight: boolean;
}

export interface Row {
  ticket: Ticket;
  /** repo#n（repo は owner を除いた名前） */
  label: string;
  state: RowState;
  cells: Cell[];
  /** 2 行目の頭（判断待ちのときだけ）。強く出す */
  lead?: string;
  /** 2 行目。実行中は空（画面が実行の記録から、いま何をしているかを出す） */
  note: string;
}

/** 路線図の組の軸。priority のときは種類を見ない */
export type GroupBy = 'kind' | 'priority';

export interface Group {
  /** 畳んだ状態の覚えに使う。軸をまたいでも衝突しない（kind:<id|untriaged> / prio:<象限|unset|finished>） */
  key: string;
  /** 種類の組のときだけ。priority の組では常に undefined */
  kind: TicketKind | undefined;
  title: string;
  rows: Row[];
}

export interface Diagram {
  groupBy: GroupBy;
  stations: Stage[];
  groups: Group[];
}

export const WAITING_LEAD = 'あなたの返事待ち';
export const UNTRIAGED_TITLE = '振り分け前';
const FINISHED_TITLE = '終わったもの';

const order = (s: Stage): number => STAGES.findIndex((x) => x.id === s);

const askKindName = (reason: string | undefined): string =>
  ASK_GROUPS.find((g) => g.id === askGroupOf(reason))?.title ?? '';

export interface DiagramContext {
  runState: RunState;
  askOf: (t: Ticket) => TicketAsk | undefined;
  /** CI の結果や、マージできるかの判定を待って止まっているチケット（待っているもの別） */
  autoWaiting: ReadonlyMap<string, AutoWait>;
  now: number;
  /** 相談のコメントを読めたチケットの、いまの相談のコメント id（答えた相談と突き合わせる。読めていなければ undefined） */
  escalationIdOf?: (t: Ticket) => number | undefined;
  /** いま定義されている種類。省くと既定 */
  kinds?: readonly KindDef[];
  /** 組の軸。省くと種類 */
  groupBy?: GroupBy;
}

function stateOf(t: Ticket, ctx: DiagramContext, ask?: TicketAsk): RowState {
  if (isFinished(t)) return 'finished';
  const phase = phaseOf(ctx.runState, t.id);
  if (phase) return phase;
  if (isWaiting(t, ctx.runState, ctx.escalationIdOf?.(t)))
    return askGroupOf(ask?.reason) === 'stuck' ? 'judgement' : 'gate';
  return 'paused';
}

function noteOf(
  t: Ticket,
  state: RowState,
  ctx: DiagramContext,
  ask?: TicketAsk,
): Pick<Row, 'lead' | 'note'> {
  const ago = agoLabel(t.updatedAt, ctx.now);
  switch (state) {
    case 'running':
      return { note: '' };
    case 'queued':
      return { note: QUEUED_TEXT };
    case 'judgement':
    case 'gate':
      return {
        lead: WAITING_LEAD,
        // 相談の中身を読むまでは、種類を言わない（言うと、読めたときに言い直しになる）
        note: ask ? ask.headline || askKindName(ask.reason) : '',
      };
    case 'finished':
      return {
        note: `${t.state === 'closed' ? 'Issue を閉じました' : '完了'}・${ago}`,
      };
    case 'paused': {
      // 答えは投稿済みなのに実行が動いていない。止めたのか、失われたのか、本人には「返事は届いている」ことが要点
      if (answeredFor(t, ctx.escalationIdOf?.(t)))
        return { note: ANSWERED_STOPPED_TEXT };
      const waiting = ctx.autoWaiting.get(t.id);
      return {
        note: waiting
          ? AUTO_WAIT_TEXT[waiting].note
          : `${stageNow(t, ctx.kinds)}で止まっています・${ago}`,
      };
    }
  }
}

const CURRENT_MARK: Record<RowState, Mark> = {
  running: 'working',
  queued: 'paused',
  judgement: 'judgement',
  gate: 'gate',
  paused: 'paused',
  finished: 'passed',
};

/** いまの駅に付ける印 */
export const currentMark = (state: RowState): Mark => CURRENT_MARK[state];

function cellsOf(t: Ticket, state: RowState, stations: Stage[]): Cell[] {
  // 完了なら手順の全部が済み。完了前に閉じたものは、いまの段階までが済み
  const progress = t.stage === 'done' ? Infinity : order(t.stage);
  // 種類を変えたあとなどで、いまの段階が手順に無いこともある。その駅にもいまの印を付ける
  const route =
    t.stage === 'done' ? t.route : [...new Set([...t.route, t.stage])];
  const onRoute = route.map(order);
  const firstAt = Math.min(...onRoute);
  const lastAt = Math.max(...onRoute);
  return stations.map((stage): Cell => {
    const at = order(stage);
    const on = route.includes(stage);
    const mark: Mark | undefined = on
      ? at < progress
        ? 'passed'
        : at === progress
          ? CURRENT_MARK[state]
          : 'todo'
      : undefined;
    return {
      stage,
      ...(mark ? { mark } : {}),
      line: !on && at > firstAt && at < lastAt,
      first: on && at === firstAt,
      last: on && at === lastAt,
      inkLeft: at <= progress,
      inkRight: at < progress,
    };
  });
}

/** 1 件だけの行（右の面の、そのチケットの駅の線に使う）。駅は、そのチケットの手順だけになる */
export const rowFor = (t: Ticket, ctx: DiagramContext): Row =>
  buildDiagram([t], ctx).groups[0]!.rows[0]!;

export function buildDiagram(tickets: Ticket[], ctx: DiagramContext): Diagram {
  // 手順に無い段階にいるチケットの、いまの駅も列に出す
  const stations = STAGES.map((s) => s.id).filter((id) =>
    tickets.some(
      (t) => t.route.includes(id) || (t.stage === id && id !== 'done'),
    ),
  );
  const rowOf = (t: Ticket): Row => {
    const ask = ctx.askOf(t);
    const state = stateOf(t, ctx, ask);
    return {
      ticket: t,
      label: `${repoName(t.repo)}#${t.number}`,
      state,
      cells: cellsOf(t, state, stations),
      ...noteOf(t, state, ctx, ask),
    };
  };
  // 更新の新しさで並べると、行が読み直しのたびに跳ぶ。終わっていないものを先に、あとは repo と番号の順
  const rowOrder = (a: Ticket, b: Ticket) =>
    Number(isFinished(a)) - Number(isFinished(b)) ||
    a.repo.localeCompare(b.repo) ||
    a.number - b.number;
  const sorted = (ts: Ticket[]): Row[] => ts.sort(rowOrder).map(rowOf);
  if (ctx.groupBy === 'priority') {
    // 終わったものを象限や「未設定」に混ぜると、どれから手を付けるかが読めなくなる。別の組に分ける
    const byQuadrant = groupByQuadrant(tickets.filter((t) => !isFinished(t)));
    return {
      groupBy: 'priority',
      stations,
      groups: [
        ...QUADRANT_ORDER.map((q) => ({
          key: `prio:${q}`,
          kind: undefined,
          title: QUADRANT_LABEL[q],
          rows: sorted(byQuadrant[q]),
        })),
        {
          key: 'prio:finished',
          kind: undefined,
          title: FINISHED_TITLE,
          rows: sorted(tickets.filter(isFinished)),
        },
      ].filter((g) => g.rows.length),
    };
  }
  const kinds: (TicketKind | undefined)[] = [
    ...(ctx.kinds ?? DEFAULT_KINDS).map((k) => k.id),
    undefined,
  ];
  return {
    groupBy: 'kind',
    stations,
    groups: kinds
      .map((kind) => ({
        key: `kind:${kind ?? 'untriaged'}`,
        kind,
        title: kind
          ? kindName(ctx.kinds ?? DEFAULT_KINDS, kind)
          : UNTRIAGED_TITLE,
        rows: sorted(tickets.filter((t) => t.kind === kind)),
      }))
      .filter((g) => g.rows.length),
  };
}
