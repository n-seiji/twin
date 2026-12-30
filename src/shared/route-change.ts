import { DEFAULT_KINDS, kindName, type KindDef } from './definitions';
import {
  STAGE_LABEL,
  type Autonomy,
  type Stage,
  type TicketKind,
} from './types';

/**
 * 「分身に聞く」から手順（routes）を変える提案。型、答えの中の提案ブロックの読み取り、カードに出す表示用の計算。
 * Node にも DOM にも依存しない（core と renderer の両方が使う）。
 *
 * モデルの出力は文字でしかない。ここで読む提案は「カードの候補」で、カードを出す前に core が検証し（core/route-proposal.ts）、
 * 変更は本人がカードのボタンを押したときだけ起きる
 */

export type ProposalStatus = 'pending' | 'applied' | 'cancelled' | 'failed';

/** 会話に保存するカード。検証を通した値だけで作る（モデルの文は入らない） */
export interface ChatProposal {
  id: string;
  repo: string;
  kind: TicketKind;
  /** カードを出したときの手順（適用のときに、いまの手順がこれと同じか確かめる） */
  before: Stage[];
  after: Stage[];
  /** カードを出したときの設定のベースブランチ。コミットする先（適用のときに、いまの設定と同じか確かめる） */
  baseBranch: string;
  /** カードを出したときの任せ方。「起きること」の PR のマージの文はこれに基づく（適用のときに、いまの設定と同じか確かめる） */
  autonomy: Autonomy;
  status: ProposalStatus;
  /** applied のとき、コミットの URL */
  commitUrl?: string;
  /** failed のとき、本人に見せる理由 */
  reason?: string;
  /** applied のとき、コミットは済んだが、ほかのことがうまくいかなかったという注意（保存されない、返すだけの値） */
  note?: string;
}

/** 答えの中のブロックから読んだだけの、まだ信じていない提案 */
export interface RawProposal {
  repo: string;
  kind: string;
  stages: string[];
}

export const PROPOSAL_OPEN = '<<<TWIN_PROPOSAL';
export const PROPOSAL_CLOSE = 'TWIN_PROPOSAL>>>';
const MAX_STAGES = 20;
const KEYS = ['kind', 'repo', 'stages'];

export const PROPOSAL_MALFORMED = '提案の形が決まりと違います';

/** 提案を出さなかった理由を、答えの文に足す 1 行にする */
export const proposalNote = (reason: string): string =>
  `（手順の変更の提案は使えませんでした: ${reason}）`;

/**
 * 材料や会話の文字から、提案の記号を無くす（TWIN_PROPOSAL の字を TWIN-PROPOSAL にする）。
 * チケットの本文や過去の答えは、書いた人の文字が入る。モデルがそれを答えに引用しても、生きた記号にならないようにする
 */
export const neutralizeProposalMarks = (text: string): string =>
  text.replaceAll('TWIN_PROPOSAL', 'TWIN-PROPOSAL');

const count = (text: string, part: string): number =>
  text.split(part).length - 1;

/**
 * 答えの文字を、本文と提案に分ける。提案は、答えの最後に 1 つだけある次の形に限る（それ以外はすべて拒否する）:
 *
 *   <<<TWIN_PROPOSAL
 *   {"repo":"owner/repo","kind":"bug","stages":["problem","implementation","review","report","done"]}
 *   TWIN_PROPOSAL>>>
 *
 * 記号の行と JSON（1 行）だけで、キーは repo・kind・stages の 3 つだけ。
 * - 答えが閉じの記号で終わっていなければ、提案ではなく、本文はそのまま（チケットの文を引用した途中の記号で、後ろが消えないように）
 * - 終わりのブロックが記号の組 1 つだけで、形が違えば提案は無く、problem に理由を返す。本文は、そのブロックより前だけ（壊れたブロックを画面に出さない）
 * - 記号が 2 組以上あれば、どれが提案か決められないので提案は無く、本文はそのまま、problem に理由を返す
 */
export function parseAnswer(raw: string): {
  text: string;
  proposal?: RawProposal;
  problem?: string;
} {
  const whole = raw.trim();
  if (!whole.endsWith(PROPOSAL_CLOSE)) return { text: whole };
  if (count(whole, PROPOSAL_OPEN) !== 1 || count(whole, PROPOSAL_CLOSE) !== 1)
    return { text: whole, problem: PROPOSAL_MALFORMED };
  const first = whole.indexOf(PROPOSAL_OPEN);
  const text = whole.slice(0, first).trimEnd();
  const bad = { text, problem: PROPOSAL_MALFORMED };
  const m = /^<<<TWIN_PROPOSAL\r?\n([^\r\n]+)\r?\nTWIN_PROPOSAL>>>$/.exec(
    whole.slice(first),
  );
  if (!m) return bad;
  let value: unknown;
  try {
    value = JSON.parse(m[1] as string);
  } catch {
    return bad;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return bad;
  const o = value as Record<string, unknown>;
  if (Object.keys(o).sort().join() !== KEYS.join()) return bad;
  const { repo, kind, stages } = o;
  if (
    typeof repo !== 'string' ||
    !repo ||
    typeof kind !== 'string' ||
    !Array.isArray(stages) ||
    !stages.length ||
    stages.length > MAX_STAGES ||
    stages.some((s) => typeof s !== 'string')
  )
    return bad;
  return { text, proposal: { repo, kind, stages: stages as string[] } };
}

export const routeEquals = (a: Stage[], b: Stage[]): boolean =>
  a.length === b.length && a.every((s, i) => s === b[i]);

/** 画面の呼び名の並び。「課題 → 実装 → レビュー」 */
export const routeLine = (route: Stage[]): string =>
  route.map((s) => STAGE_LABEL[s]).join(' → ');

export const proposalTitle = (
  p: Pick<ChatProposal, 'repo' | 'kind'>,
  kinds: readonly KindDef[] = DEFAULT_KINDS,
): string => `${p.repo} の「${kindName(kinds, p.kind)}」の手順`;

export interface RouteCell {
  stage: Stage;
  /** removed は今の手順だけにあるもの、added は新しい手順だけにあるもの */
  mark: 'same' | 'removed' | 'added';
}

/** 今と新しいの 2 行。外れるステージは今の行に removed、増えるステージは新しい行に added を付ける */
export function routeRows(
  before: Stage[],
  after: Stage[],
): { before: RouteCell[]; after: RouteCell[] } {
  return {
    before: before.map((stage) => ({
      stage,
      mark: after.includes(stage) ? 'same' : 'removed',
    })),
    after: after.map((stage) => ({
      stage,
      mark: before.includes(stage) ? 'same' : 'added',
    })),
  };
}

/** カードに出す、コミットの先 */
export const commitTargetLine = (
  p: Pick<ChatProposal, 'repo' | 'baseBranch'>,
): string => `${p.repo} の ${p.baseBranch} に直接コミットします`;

/** 外れるステージごとの、本人に見せる文。コードの動き（orchestrator、landing）に合わせてある */
const REMOVED: Partial<Record<Stage, string>> = {
  problem: '課題の深掘り（①）をしなくなります。',
  solutions: '解決策の検討（②）をしなくなります。',
  selection: '解決策の選択の AI レビュー（③）をしなくなります。',
  spec: '仕様（受け入れ基準とタスク）の作成と承認をしなくなります。実装は受け入れ基準なしで始まり、AI レビュー（⑤）での受け入れ基準の照合は、すでに仕様が承認されているチケットだけになります。',
  report: '結果共有（⑥）をしなくなります。',
};

const ADDED: Partial<Record<Stage, string>> = {
  problem: '課題の深掘り（①）が入ります。',
  solutions: '解決策の検討（②）が入ります。',
  selection: '解決策の選択の AI レビュー（③）が入ります。',
  spec: '仕様（受け入れ基準とタスク）の作成と承認が入ります。実装のあとのレビューで、受け入れ基準ごとに照合します。',
  implementation: '実装（④）が入ります。実装の変更は AI レビューを通ります。',
  review: 'AI レビュー（⑤）が入ります。',
  report: '結果共有（⑥）が入ります。',
};

/**
 * PR のマージの判断（landing）は、結果共有（⑥）の終わりに、手順に実装があるときだけ動く
 * （orchestrator の `stage === 'report' && next === 'done' && route.includes('implementation')`）
 */
const runsMerge = (route: Stage[]): boolean =>
  route.includes('implementation') && route.includes('report');

/**
 * レビューが外れる手順で、進行中のチケットがどうなるか（orchestrator の「手順に無いステージ」の分岐）:
 * - 手順に無いステージにいて、手順にレビューが無く、(実装かレビューにいる、または実装済みの記録がある) なら、確認が出る
 * - 手順にあるステージ（結果共有が残るなら、結果共有）にいるチケットは、この分岐を通らない
 */
function reviewRemovedLine(before: Stage[], after: Stage[]): string {
  const atReport = after.includes('report')
    ? `結果共有の段階にいるチケットは、確認なしでそのまま結果共有を終えて完了します${before.includes('implementation') ? '（PR はマージされず、開いたままです）' : ''}。`
    : '結果共有の段階にいるチケットは、実装済みの記録があれば確認が出て、無ければ完了へ進みます。';
  return `AI レビュー（⑤）をしなくなります。実装またはレビューの段階にいるチケットは、手順にレビューが無いので、続ける前にあなたへ確認が出ます。${atReport}`;
}

/**
 * 手順に実装と結果共有がそろい、PR のマージの判断が新しく動くとき、そのあとどうなるか。
 * landing の `confirmed || (autonomy === 'dark' && !humanNeeded)` に基づく: 分身が自分でマージできるのは dark のときだけで、
 * そのときも、AI レビュアーが人の確認は不要と判断し、変更の大きさと触れたパスが基準内で、確かめる手段がある場合だけ。
 * AI レビュアーの判断と変更の大きさは PR ができるまで分からないので、dark では「そうでなければ確認が出る」と言う
 */
function mergeStartLine(autonomy: Autonomy): string {
  const head =
    'この種類で、PR のマージの判断（結果共有の終わりに行う）が動くようになります。';
  return autonomy === 'dark'
    ? `${head}いまの任せ方は dark なので、AI レビュアーが「人の確認は不要」と判断し、変更の大きさと触れたパスが WORKFLOW.md の merge の基準内で、確かめる手段（確認コマンドか GitHub のチェック）があるときは、分身が自分で PR をマージします。そうでなければ、マージの前にあなたへ確認が出ます。`
    : `${head}いまの任せ方は ${autonomy} なので、分身は自分ではマージせず、必ずマージの前にあなたへ確認が出ます（あなたが「マージする」と答えたときだけマージします）。`;
}

/**
 * 手順の変更で何が起きるかを、本人向けの文にする（モデルの文ではなく、変更前後の手順と任せ方だけから作る）。
 * - PR のマージの判断（landing）は、実装と結果共有がそろう手順だけで動く。そろわなくなる、そろうようになる、のどちらも言う
 * - 手順に無いステージにいるチケットは、次に動かすときに手順の次のステージへ進む（レビューが外れるときの例外は reviewRemovedLine）
 */
export function routeConsequences(
  before: Stage[],
  after: Stage[],
  autonomy: Autonomy,
): string[] {
  const removed = before.filter((s) => s !== 'done' && !after.includes(s));
  const added = after.filter((s) => s !== 'done' && !before.includes(s));
  const lines: string[] = [];
  for (const s of removed) {
    if (s === 'implementation')
      lines.push(
        runsMerge(before)
          ? '実装（④）をしなくなります。コードを書く段階が無くなるので、PR のマージの判断（結果共有の終わりに行う）も動きません。'
          : '実装（④）をしなくなります。コードを書く段階が無くなります。',
      );
    else if (s === 'review') lines.push(reviewRemovedLine(before, after));
    else if (s === 'report')
      lines.push(
        runsMerge(before) && after.includes('implementation')
          ? '結果共有（⑥）をしなくなります。PR のマージの判断はこの段階の終わりに行うので、分身は PR をマージせず、確認も出しません（PR は開いたままです）。'
          : (REMOVED.report as string),
      );
    else lines.push(REMOVED[s] as string);
  }
  for (const s of added) lines.push(ADDED[s] as string);
  if (runsMerge(after) && !runsMerge(before))
    lines.push(mergeStartLine(autonomy));
  if (removed.length)
    lines.push(
      '外れた段階にいるチケットは、次に動かすとき、手順の次の段階へ進みます。',
    );
  return lines;
}
