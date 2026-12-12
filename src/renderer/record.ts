import {
  type RunEvent,
  type Stage,
  type Ticket,
  type TicketComment,
} from '../shared/types';
import { STAGES } from './home';
import { VERDICT_LABEL } from './journey';
import { stripMarkers } from './run-view';

// ダイヤの右の面の、駅ごとの記録。通った駅といまの駅を古い順に並べ、それぞれに成果の 1 行と、その駅の記録コメント・実行の記録をつける。
// 実行の記録（画面のイベント）だけでは足りない（実行し直すと消え、保存は 7 日・500 件まで）ので、
// 駅の並びと成果は Issue のコメントから作り、実行の記録は付け足しにする。

export interface StationRecord {
  /** 駅。駅が分からない記録は undefined（その他） */
  stage: Stage | undefined;
  current: boolean;
  /** 通った駅の 1 行。記録コメントも AI レビューも無ければ空 */
  outcome: string;
  /** この駅の記録コメントと AI レビュー（古い順） */
  comments: TicketComment[];
  events: RunEvent[];
}

const order = (s: Stage): number => STAGES.findIndex((x) => x.id === s);

const RESULT_HEADING = '#### 成果';

/** 記録コメントの、見出しと目印を除いた最初の文。「成果」の見出しがあれば、その下 */
function firstSentence(body: string): string {
  const lines = stripMarkers(body).split('\n');
  const result = lines.indexOf(RESULT_HEADING);
  return (
    lines
      .slice(result + 1)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#')) ?? ''
  );
}

/** コメントが付く駅。記録コメントはその駅、AI レビューは見た対象の駅（選択か、実装のレビュー） */
function stationOf(c: TicketComment): Stage | undefined {
  const { kind, attrs } = c.marker ?? { kind: '', attrs: {} };
  if (kind === 'stage' && attrs.stage && order(attrs.stage as Stage) >= 0)
    return attrs.stage as Stage;
  if (kind === 'review')
    return attrs.gate === 'selection' ? 'selection' : 'review';
  return undefined;
}

function outcomeOf(comments: TicketComment[]): string {
  const stage = comments.findLast((c) => c.marker?.kind === 'stage');
  if (stage) return firstSentence(stage.body);
  const verdict = comments.findLast((c) => c.marker?.kind === 'review');
  const label = VERDICT_LABEL[verdict?.marker?.attrs.verdict ?? ''];
  return label ? `AI レビュー: ${label}` : '';
}

export function stationRecords(
  t: Ticket,
  comments: TicketComment[],
  events: RunEvent[],
): StationRecord[] {
  const finished = t.stage === 'done';
  const progress = finished ? Infinity : order(t.stage);
  const byStage = (s: Stage | undefined) => ({
    comments: comments.filter((c) => stationOf(c) === s),
    events: events.filter((e) => e.stage === s),
  });
  // 手順のうち、ここまでに通った駅といまの駅。手順に無い駅にいるときも、いまの駅は出す。
  // これからの駅でも、記録があるもの（戻ってきた、など）は落とさない
  const shown = STAGES.map((s) => s.id).filter((id) => {
    if (id === 'done') return false;
    const own = byStage(id);
    return (
      (t.route.includes(id) && order(id) <= progress) ||
      id === t.stage ||
      own.comments.length > 0 ||
      own.events.length > 0
    );
  });
  const stations = shown.map((stage): StationRecord => {
    const own = byStage(stage);
    return {
      stage,
      current: !finished && stage === t.stage,
      outcome: outcomeOf(own.comments),
      ...own,
    };
  });
  // 「完了しました」など、段階が完了の記録も落とさない（完了は駅として出さないので、その他に置く）
  const loose = events.filter((e) => !e.stage || e.stage === 'done');
  return loose.length
    ? [
        ...stations,
        {
          stage: undefined,
          current: false,
          outcome: '',
          comments: [],
          events: loose,
        },
      ]
    : stations;
}

/**
 * 駅の記録を開いて描くか。本人に聞いているあいだ、いまの駅では何も動いておらず、相談が大事なことを持つので、畳んで始める。
 * 本人が開いたら、その選び（openState の true）を覚える
 */
export const stationOpen = (
  current: boolean,
  asking: boolean,
  remembered: boolean | undefined,
): boolean => (current && !asking) || remembered === true;
