import { KIND_NAME, STAGE_LABEL, type Stage, type TicketKind } from './types';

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
  status: ProposalStatus;
  /** applied のとき、コミットの URL */
  commitUrl?: string;
  /** failed のとき、本人に見せる理由 */
  reason?: string;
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
 * 答えの文字を、本文と提案に分ける。提案は、答えの最後に 1 つだけある次の形に限る（それ以外はすべて拒否する）:
 *
 *   <<<TWIN_PROPOSAL
 *   {"repo":"owner/repo","kind":"bug","stages":["problem","implementation","review","report","done"]}
 *   TWIN_PROPOSAL>>>
 *
 * 記号の行と JSON（1 行）だけで、キーは repo・kind・stages の 3 つだけ。形が違えば提案は無く、problem に理由を返す。
 * そのとき本文は、最初の記号より前だけ（壊れたブロックを画面に出さない）
 */
export function parseAnswer(raw: string): {
  text: string;
  proposal?: RawProposal;
  problem?: string;
} {
  const whole = raw.trim();
  const marks = [whole.indexOf(PROPOSAL_OPEN), whole.indexOf(PROPOSAL_CLOSE)]
    .filter((i) => i >= 0)
    .sort((a, b) => a - b);
  const first = marks[0];
  if (first === undefined) return { text: whole };
  const text = whole.slice(0, first).trimEnd();
  const bad = { text, problem: PROPOSAL_MALFORMED };
  const m = /^<<<TWIN_PROPOSAL\r?\n([^\r\n]+)\r?\nTWIN_PROPOSAL>>>$/.exec(
    whole.slice(first),
  );
  if (!m) return bad;
  const json = m[1] as string;
  if (json.includes(PROPOSAL_OPEN) || json.includes(PROPOSAL_CLOSE)) return bad;
  let value: unknown;
  try {
    value = JSON.parse(json);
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

export const proposalTitle = (p: Pick<ChatProposal, 'repo' | 'kind'>): string =>
  `${p.repo} の「${KIND_NAME[p.kind]}」の手順`;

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

/** 外れるステージごとの、本人に見せる文。コードの動き（orchestrator、landing）に合わせてある */
const REMOVED: Partial<Record<Stage, string>> = {
  problem: '課題の深掘り（①）をしなくなります。',
  solutions: '解決策の検討（②）をしなくなります。',
  selection: '解決策の選択の AI レビュー（③）をしなくなります。',
  review:
    'AI レビュー（⑤）をしなくなります。実装まで進んでいるチケットは、手順にレビューが無いので、続ける前にあなたへ確認が出ます。',
  report: '結果共有（⑥）をしなくなります。',
};

const ADDED: Partial<Record<Stage, string>> = {
  problem: '課題の深掘り（①）が入ります。',
  solutions: '解決策の検討（②）が入ります。',
  selection: '解決策の選択の AI レビュー（③）が入ります。',
  implementation: '実装（④）が入ります。実装の変更は AI レビューを通ります。',
  review: 'AI レビュー（⑤）が入ります。',
  report: '結果共有（⑥）が入ります。',
};

/**
 * 手順の変更で何が起きるかを、本人向けの文にする（モデルの文ではなく、変更前後の手順だけから作る）。
 * - PR のマージの判断（landing）は、実装を含む手順の結果共有（⑥）の終わりで動く。実装が外れる、結果共有が外れる、のどちらでも動かなくなる
 * - 手順に無いステージにいるチケットは、次に動かすときに手順の次のステージへ進む
 */
export function routeConsequences(before: Stage[], after: Stage[]): string[] {
  const removed = before.filter((s) => s !== 'done' && !after.includes(s));
  const added = after.filter((s) => s !== 'done' && !before.includes(s));
  const lines: string[] = [];
  for (const s of removed) {
    if (s === 'implementation')
      lines.push(
        '実装（④）をしなくなります。コードを書く段階が無くなるので、PR のマージの判断（結果共有の終わりに行う）も動きません。',
      );
    else if (s === 'report')
      lines.push(
        after.includes('implementation')
          ? '結果共有（⑥）をしなくなります。PR のマージの判断はこのステージの終わりに行うので、分身は PR をマージせず、確認も出しません。'
          : (REMOVED.report as string),
      );
    else lines.push(REMOVED[s] as string);
  }
  for (const s of added) lines.push(ADDED[s] as string);
  if (removed.length)
    lines.push(
      '外れたステージにいるチケットは、次に動かすとき、手順の次のステージへ進みます。',
    );
  return lines;
}
