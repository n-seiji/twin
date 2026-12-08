import { askGroupOf, type AskGroup } from '../shared/ask-group';
import type { PullRequest, Ticket } from '../shared/types';
import { stationName } from './home';

/**
 * チケットの面の頭に出す「いまの状況」の文。本体が知っている事実（駅、動いているか、PR、本人に聞いていること）から、
 * 決まった言い回しで組み立てる。分身が書いた文は混ぜない（古くなる、作り話が混ざる）。声に出して読める形にする
 */

export interface StatusInput {
  ticket: Ticket;
  /** 実行中か */
  running: boolean;
  /** 直近の実行が CI の結果待ちで終わったか */
  ciWaiting: boolean;
  pullRequests: PullRequest[];
  /** いまの相談の印の reason。無い、または相談がまだ読めていないときは undefined */
  askReason: string | undefined;
}

const NOTHING_TO_ASK = 'あなたに聞くことは今はありません。';

const ASK: Record<AskGroup, string> = {
  merge: 'あなたに聞いているのは、マージしてよいかです。',
  permission: 'あなたに聞いているのは、操作を許可してよいかです。',
  stuck: 'あなたに聞いているのは、分身が進められない点の判断です。',
};

const CHECKS: Record<PullRequest['checks'], string | undefined> = {
  passing: 'CI は通っています',
  failing: 'CI は失敗しています',
  pending: 'CI はまだ動いています',
  none: undefined,
};

/** 作業中の PR（下書き・レビュー待ち）を優先し、無ければ最後の 1 つ */
function pullRequestSentence(prs: PullRequest[]): string {
  const pr =
    prs.find((p) => p.state === 'draft' || p.state === 'open') ?? prs.at(-1);
  if (!pr) return '';
  const n = `PR #${pr.number}`;
  if (pr.state === 'merged') return `${n} はマージ済みです。`;
  if (pr.state === 'closed') return `${n} は閉じています。`;
  const phrase = pr.state === 'draft' ? '下書き' : 'レビュー待ち';
  const checks = CHECKS[pr.checks];
  return checks ? `${n} は${phrase}で、${checks}。` : `${n} は${phrase}です。`;
}

function positionSentence(i: StatusInput): string {
  const t = i.ticket;
  const station = `いまは${stationName(t.stage, t.kind)}の駅`;
  if (i.running)
    return t.kind
      ? `${station}で、分身が進めています。`
      : 'いま分身が、種類を振り分けています。';
  if (t.needsHuman) return `${station}で、あなたの返事を待っています。`;
  if (i.ciWaiting) return `${station}で、CI の結果を待っています。`;
  if (!t.kind) return 'まだ振り分け前で、分身は動いていません。';
  return `${station}で止まっていて、分身は動いていません。`;
}

/** 「いまの状況」の 1〜3 文 */
export function ticketStatus(i: StatusInput): string {
  const t = i.ticket;
  const pr = pullRequestSentence(i.pullRequests);
  if (t.state === 'closed') return `この Issue は閉じています。${pr}`;
  if (t.stage === 'done') return `完了しています。${pr}`;
  const waiting = t.needsHuman && !i.running;
  const ask = waiting
    ? i.askReason
      ? ASK[askGroupOf(i.askReason)]
      : ''
    : NOTHING_TO_ASK;
  return `${positionSentence(i)}${pr}${ask}`;
}
