import type { KindDef } from '../shared/definitions';
import { askGroupOf, type AskGroup } from '../shared/ask-group';
import type { PullRequest, Ticket } from '../shared/types';
import { AUTO_WAIT_TEXT, type AutoWait } from './ci-wait';
import { CLOSED_PR_ASK } from './closed-pr';
import { stationNoun } from './home';
import type { Phase } from './run-state';

/**
 * チケットの面の頭に出す「いまの状況」の文。本体が知っている事実（段階、動いているか、PR、本人に聞いていること）から、
 * 決まった言い回しで組み立てる。分身が書いた文は混ぜない（古くなる、作り話が混ざる）。声に出して読める形にする
 */

export interface StatusInput {
  ticket: Ticket;
  /** 動いているか、順番を待っているか（どちらでもなければ undefined） */
  phase: Phase | undefined;
  /** 直近の実行が、CI の結果、またはマージできるかの判定を待って終わったか */
  autoWait: AutoWait | undefined;
  pullRequests: PullRequest[];
  /** いまの相談の印の reason。無い、または相談がまだ読めていないときは undefined */
  askReason: string | undefined;
  /** 閉じた PR のマージ確認か（closed-pr.ts の closedPrOf が決める） */
  closedPr?: boolean;
  /** 本人の答えを投稿したが、実行が動いていない（面は相談を隠している） */
  answered: boolean;
  /** いま定義されている種類。省くと既定 */
  kinds?: readonly KindDef[];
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

/**
 * 言う PR は 1 つ: 開いている（下書きを含む）もの、無ければマージ済み、無ければ閉じたもの。
 * 開いている PR を「レビュー待ち」とは言わない（本人にマージを聞いている間や、分身がまだ実装している間も開いている）
 */
function pullRequestSentence(prs: PullRequest[]): string {
  const pr =
    prs.find((p) => p.state === 'draft' || p.state === 'open') ??
    prs.findLast((p) => p.state === 'merged') ??
    prs.findLast((p) => p.state === 'closed');
  if (!pr) return '';
  const n = `PR #${pr.number}`;
  if (pr.state === 'merged') return `${n} はマージ済みです。`;
  if (pr.state === 'closed') return `${n} は閉じています。`;
  const checks = CHECKS[pr.checks];
  if (pr.state === 'draft')
    return checks ? `${n} は下書きで、${checks}。` : `${n} は下書きです。`;
  return checks ? `${n} は開いていて、${checks}。` : `${n} は開いています。`;
}

function positionSentence(i: StatusInput): string {
  const t = i.ticket;
  const station = `いまは${stationNoun(t.stage, t.kind, i.kinds)}の段階`;
  if (i.phase === 'queued')
    return `${station}で、順番を待っています（ほかのチケットが終わると始まります）。`;
  if (i.phase === 'running')
    return t.kind
      ? `${station}で、分身が進めています。`
      : 'いま分身が、種類を振り分けています。';
  if (i.answered)
    return `${station}で、返事を受け取りました。分身はまだ続きを始めていません（「続きを進める」で始められます）。`;
  if (t.needsHuman) return `${station}で、あなたの返事を待っています。`;
  if (i.autoWait)
    return `${station}で、${AUTO_WAIT_TEXT[i.autoWait].sentence}。`;
  if (!t.kind) return 'まだ振り分け前で、分身は動いていません。';
  return `${station}で止まっていて、分身は動いていません。`;
}

/** 「いまの状況」の 1〜3 文 */
export function ticketStatus(i: StatusInput): string {
  const t = i.ticket;
  const pr = pullRequestSentence(i.pullRequests);
  if (t.state === 'closed') return `この Issue は閉じています。${pr}`;
  if (t.stage === 'done') return `完了しています。${pr}`;
  const waiting = t.needsHuman && !i.phase;
  if (waiting && i.answered) return `${positionSentence(i)}${pr}`;
  const ask = waiting
    ? i.askReason
      ? i.closedPr
        ? CLOSED_PR_ASK
        : ASK[askGroupOf(i.askReason)]
      : ''
    : NOTHING_TO_ASK;
  return `${positionSentence(i)}${pr}${ask}`;
}
