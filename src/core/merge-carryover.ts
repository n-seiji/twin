import type { Autonomy, TicketComment } from '../shared/types';
import {
  parseLandingReply,
  type AnswerRecord,
  type ApprovalRecord,
  type ConsultationRecord,
} from './landing';

/**
 * 「マージする」の持ち越し（仕様書 7.7）。supervised で、本人がアプリで「マージする」と答えたあと、
 * 分身が自分でコンフリクトを直して先頭が変わっただけなら、もう一度は聞かず、dark と同じ基準（レビュアー、下限、確認）で決める。
 * ここは「証拠が揃っているか」だけを決める純関数で、基準そのものは着地が dark と同じ式で使う（別の写しを持たない）。
 * 迷うときは使わない側（聞く）に倒す
 */

/**
 * 着地がコンフリクトを直しに戻るときに、分身の本体が残す記録（state/conflicts.jsonl）。
 * Issue の印は本人のアカウントで誰でも書けるので、持ち越しは、この記録と突き合わせた印だけを読む。
 * approvedBy: そのとき着地が読んでいた、本人の「マージする」の返答（確認のコメントの id と、返答のコメントの id）。
 * 持ち越しで 2 回目に直しに戻るときも、同じ返答を引き継ぐ
 */
export interface ConflictRecord {
  ticket: string;
  pr: number;
  /** 分身が書いた `twin:conflict` のコメントの id */
  commentId: number;
  base: string;
  /** 直しに戻る前の PR の先頭 */
  head: string;
  /** 記録した時刻（この端末の時計。unpushed の記録と比べる） */
  at: string;
  approvedBy?: { consultation: number; answer: number };
}

/** 作業用のコピーと PR の先頭がずれて、実装に戻して push し直させた記録（state/unpushed.jsonl）。ほかの人が積んだコミットを取り込んだかもしれない */
export interface UnpushedRecord {
  ticket: string;
  at: string;
}

/** 本人が実行を止めた印（state/answer-marks.jsonl の stopped）。答えた確認が分かるときは、その id を持つ */
export interface StopRecord {
  at: string;
  consultationCommentId?: number;
}

/** 持ち越しの期限。最初のコンフリクトの記録からの時間。本人の「マージする」が、何日も前の判断のまま効き続けない */
export const CARRYOVER_MAX_AGE_MS = 72 * 60 * 60 * 1000;

export interface CarryoverInput {
  autonomy: Autonomy;
  ticket: string;
  pr: number;
  owner: string;
  /** 着地が評価する先頭（AI レビュアーが承認した先頭。GitHub の先頭と同じであることは着地が確かめる） */
  head: string;
  /** Issue のコメント（古い順） */
  comments: TicketComment[];
  consultations: ConsultationRecord[];
  answers: AnswerRecord[];
  conflicts: ConflictRecord[];
  approvals: ApprovalRecord[];
  unpushed: UnpushedRecord[];
  /** このチケットの、本人が実行を止めた印 */
  stops: StopRecord[];
  /** いまの時刻（ms）。期限の判定に使う（時計を差し替えられるように、呼ぶ側が渡す） */
  now: number;
  /** 同じ PR で直しに戻れる回数の上限 */
  maxAttempts: number;
}

export type Carryover =
  | {
      applies: true;
      /** 持ち越す、本人の「マージする」の確認と返答のコメントの id */
      consultation: number;
      answer: number;
      /** 同じ返答のもとで直しに戻った回数 */
      attempts: number;
      /** 本人が「マージする」と答えたときに見せた先頭。今の先頭の祖先であることを、着地が GitHub に確かめる */
      approvedHead: string;
      /** 直したときに取り込んだベースの sha。どれも今の先頭に含まれていなければならない */
      bases: string[];
    }
  | { applies: false; why: string };

export function approvedMergeCarryover(i: CarryoverInput): Carryover {
  const no = (why: string): Carryover => ({ applies: false, why });
  // assist は PR を出さない任せ方で、持ち越さない。dark は着地の基準で元から決める
  if (i.autonomy !== 'supervised')
    return no('持ち越すのは supervised だけです');

  const all = i.conflicts
    .filter((r) => r.ticket === i.ticket && r.pr === i.pr)
    .sort((a, b) => a.commentId - b.commentId);
  const by = all.at(-1)?.approvedBy;
  if (!by)
    return no('本人の「マージする」を読んだ着地のコンフリクトの記録が無い');
  const sameBy = (r: ConflictRecord) =>
    r.approvedBy?.consultation === by.consultation &&
    r.approvedBy.answer === by.answer;
  // 最初にこの答えを引き継いだ記録から後ろは、すべて同じ答えを持っていなければならない。途中で途切れたら、その間に別の経路で直したことになる
  const group = all.slice(all.findIndex(sameBy));
  if (!group.every(sameBy))
    return no('コンフリクトの記録の鎖の途中に、同じ答えを持たない記録がある');
  if (group.length > i.maxAttempts) return no('直しに戻った回数が上限を超えた');

  const at = (id: number) => i.comments.findIndex((c) => c.id === id);
  const ask = i.comments.find(
    (c) =>
      c.id === by.consultation &&
      c.author === i.owner &&
      c.marker?.kind === 'escalation',
  );
  const recorded = i.consultations.find(
    (k) =>
      k.ticket === i.ticket &&
      k.commentId === by.consultation &&
      k.reason === 'merge',
  );
  if (
    !ask ||
    !recorded?.head ||
    ask.marker?.attrs.reason !== 'merge' ||
    ask.marker.attrs.head !== recorded.head
  )
    return no('マージの確認が、分身の記録と合わない');
  if ((group[0] as ConflictRecord).head !== recorded.head)
    return no('コンフリクトを見つけた先頭が、確認が見せた先頭と違う');

  // 新しい確認が出ていたら、本人の答えはもう別の話に移っている
  const lastAsk = i.comments.findLast(
    (c) => c.author === i.owner && c.marker?.kind === 'escalation',
  );
  if (lastAsk?.id !== ask.id) return no('その後に別の確認が出ている');

  const answer = i.comments.find(
    (c) =>
      c.id === by.answer &&
      c.author === i.owner &&
      !c.byTwin &&
      at(c.id) > at(ask.id),
  );
  if (
    !answer ||
    !i.answers.some(
      (a) =>
        a.ticket === i.ticket &&
        a.consultationCommentId === ask.id &&
        a.commentId === answer.id,
    )
  )
    return no('アプリで答えた記録が無い');
  if (parseLandingReply('merge', answer.body) !== 'merge')
    return no('返答が「マージする」ではない');
  const humans = i.comments
    .slice(at(ask.id) + 1)
    .filter((c) => !c.byTwin && c.author === i.owner);
  if (humans.length !== 1)
    return no('答えのあとに、本人がほかのことを書いている');

  for (const r of group) {
    const c = i.comments.find((x) => x.id === r.commentId);
    if (
      !c?.byTwin ||
      c.marker?.kind !== 'conflict' ||
      c.marker.attrs.pr !== String(i.pr) ||
      c.marker.attrs.base !== r.base ||
      at(c.id) < at(answer.id)
    )
      return no('コンフリクトの印が、記録と合わない、または答えより前');
  }

  // 直したあとの先頭は、分身の実行がレビューして承認したものでなければならない。
  // 承認の記録は分身の本体だけが書く。承認のあとにほかのコミットが積まれたら、先頭が記録とずれる
  const approvedBetween = (head: string, after: number, before?: number) =>
    i.approvals.some(
      (a) =>
        a.ticket === i.ticket &&
        a.gate === 'review' &&
        a.verdict === 'approve' &&
        a.pr === i.pr &&
        a.head === head &&
        a.commentId > after &&
        (before === undefined || a.commentId < before),
    );
  for (const [k, r] of group.entries())
    if (k > 0) {
      const prev = group[k - 1] as ConflictRecord;
      if (!approvedBetween(r.head, prev.commentId, r.commentId))
        return no(
          '2 回目のコンフリクトの先頭が、直したあとのレビューの承認と合わない',
        );
    }
  const last = group.at(-1) as ConflictRecord;
  if (i.head === last.head)
    return no('コンフリクトを見つけた先頭から進んでいない');
  if (!approvedBetween(i.head, last.commentId))
    return no('今の先頭が、直したあとのレビューの承認の記録と合わない');

  const first = Date.parse((group[0] as ConflictRecord).at);
  if (!(i.now - first <= CARRYOVER_MAX_AGE_MS))
    return no('本人の答えから 72 時間を過ぎた');
  // 答えたあとに本人が実行を止めたのは、考えが変わったということ。止めた印は答えた確認の id か、答えのあとの時刻で見る
  const answeredAt = Date.parse(answer.createdAt);
  if (
    i.stops.some(
      (s) =>
        s.consultationCommentId === ask.id || Date.parse(s.at) >= answeredAt,
    )
  )
    return no('答えたあとに、本人が実行を止めた');
  if (
    i.unpushed.some((u) => u.ticket === i.ticket && Date.parse(u.at) >= first)
  )
    return no(
      '直す途中で、作業用のコピーと PR がずれた（ほかのコミットが入ったかもしれない）',
    );

  return {
    applies: true,
    consultation: ask.id,
    answer: answer.id,
    attempts: group.length,
    approvedHead: recorded.head,
    bases: [...new Set(group.map((r) => r.base))],
  };
}
