import type { TwinHome } from './home';
import type { Ticket } from '../shared/types';

/**
 * 「いまの相談に、本人の答えを投稿済みで、実行がまだ読んでいないか」。アプリを閉じて開き直しても、答えたはずの相談を出し直さないための印。
 * 相談は consultations.jsonl の最後の 1 件、答えは answers.jsonl の、投稿まで済んだ行（commentId がある）で見る。
 * 投稿の前に書く途中の行だけでは、答えたことにしない（投稿が落ちたかもしれない）。
 *
 * 実行が答えを読んだこと（consumed）、実行を止めたこと（stopped）、実行を始めたこと（started）は、answers.jsonl ではなく
 * state/answer-marks.jsonl に書く。answers.jsonl は、consultationCommentId を持つ行を「本人がその確認に答えた」と読む側（マージの承認など）があり、
 * 同じ形の行を足すと、読まれただけのものが答えに見えるため
 */

interface ConsultationRow {
  ticket: string;
  commentId: number;
}
interface PostedAnswerRow {
  ticket: string;
  commentId: number;
  consultationCommentId: number;
}

const isNum = (v: unknown): v is number => typeof v === 'number';
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null;

const isConsultation = (v: unknown): v is ConsultationRow =>
  isObj(v) && typeof v.ticket === 'string' && isNum(v.commentId);

const isPostedAnswer = (v: unknown): v is PostedAnswerRow =>
  isObj(v) &&
  typeof v.ticket === 'string' &&
  isNum(v.commentId) &&
  isNum(v.consultationCommentId);

/** 返答待ちのチケットのうち、いまの相談に答えを投稿済みで実行がまだ読んでいないものに、その相談のコメント id（answeredConsultation）を付ける。形の合わない行は捨てる */
export function attachAnswered(
  home: Pick<TwinHome, 'readJsonl'>,
  tickets: Ticket[],
  posted: ReadonlyMap<string, { consultation: number }> = new Map(),
): Ticket[] {
  if (!tickets.some((t) => t.needsHuman)) return tickets;
  const current = new Map<string, number>();
  for (const r of home.readJsonl<unknown>('state/consultations.jsonl'))
    if (isConsultation(r)) current.set(r.ticket, r.commentId);
  const key = (ticket: string, consultation: number) =>
    `${ticket}@${consultation}`;
  const answered = new Set(
    home
      .readJsonl<unknown>('state/answers.jsonl')
      .filter(isPostedAnswer)
      .map((r) => key(r.ticket, r.consultationCommentId)),
  );
  // 実行が読んだ答え。また返答待ちにされても、古い答えで「答え済み」にしない
  const marks = readMarks(home);
  for (const mark of marks)
    if (mark.kind === 'posted' && mark.consultationCommentId !== undefined)
      answered.add(key(mark.ticket, mark.consultationCommentId));
  const consumed = new Set(
    marks
      .filter((r) => r.kind === 'consumed')
      .map((r) => key(r.ticket, r.consultationCommentId as number)),
  );
  return tickets.map((t) => {
    const consultation = current.get(t.id);
    return t.needsHuman &&
      consultation !== undefined &&
      (answered.has(key(t.id, consultation)) ||
        posted.get(t.id)?.consultation === consultation) &&
      !consumed.has(key(t.id, consultation))
      ? { ...t, answeredConsultation: consultation }
      : t;
  });
}

const MARKS_FILE = 'state/answer-marks.jsonl';

type MarkKind = 'posted' | 'consumed' | 'stopped' | 'started';
interface MarkRow {
  ticket: string;
  kind: MarkKind;
  /** consumed では必ずある。stopped と started では、返答の投稿から始めた実行が答えていた相談が分かるときだけ（手で始めた started には無い） */
  consultationCommentId?: number;
  at?: string;
}

const isMark = (v: unknown): v is MarkRow =>
  isObj(v) &&
  typeof v.ticket === 'string' &&
  (v.kind === 'posted' ||
    v.kind === 'consumed' ||
    v.kind === 'stopped' ||
    v.kind === 'started') &&
  (v.consultationCommentId === undefined || isNum(v.consultationCommentId)) &&
  (v.at === undefined || typeof v.at === 'string') &&
  ((v.kind !== 'consumed' && v.kind !== 'posted') ||
    isNum(v.consultationCommentId));

const readMarks = (home: Pick<TwinHome, 'readJsonl'>): MarkRow[] =>
  home.readJsonl<unknown>(MARKS_FILE).filter(isMark);

const appendMark = (
  home: Pick<TwinHome, 'appendJsonl'>,
  row: Omit<MarkRow, 'kind'> & { kind: MarkKind },
): void =>
  home.appendJsonl(MARKS_FILE, { ...row, at: new Date().toISOString() });

/**
 * 実行が、この相談への本人の返答を読んだ（返答待ちを解いた）。この答えは、もう「実行が読んでいない答え」ではない。
 * 読むのは GitHub の最新の相談への返答だが、答え済みの判定は手元の最新の相談（consultations.jsonl）で見る。
 * 別の場所で出た相談などで両者が違うと、手元の相談の答えが読まれないまま残るので、手元の最新の相談も読んだことにする
 */
export function recordConsumed(
  home: Pick<TwinHome, 'appendJsonl' | 'readJsonl'>,
  ticket: string,
  consultationCommentId: number,
): void {
  appendMark(home, { ticket, kind: 'consumed', consultationCommentId });
  const local = home
    .readJsonl<unknown>('state/consultations.jsonl')
    .filter(isConsultation)
    .findLast((r) => r.ticket === ticket)?.commentId;
  if (local !== undefined && local !== consultationCommentId)
    appendMark(home, {
      ticket,
      kind: 'consumed',
      consultationCommentId: local,
    });
}

/**
 * 実行を始めた。それより前の stopped は、もう効かない。
 * 返答の投稿のあとに書くものは、答えた相談の id を持つ（自動の始め直しの証拠。startedForAnswer）。「続きを進める」の手動の開始は持たない
 */
export const recordStarted = (
  home: Pick<TwinHome, 'appendJsonl'>,
  ticket: string,
  consultationCommentId?: number,
): void =>
  appendMark(home, {
    ticket,
    kind: 'started',
    ...(consultationCommentId !== undefined ? { consultationCommentId } : {}),
  });

// コメント ID の保存失敗時に表示だけを復元する。マージ承認や自動再開には使わない。
export const recordPosted = (
  home: TwinHome,
  ticket: string,
  consultationCommentId: number,
) => appendMark(home, { ticket, kind: 'posted', consultationCommentId });

/** 本人が実行を止めた（または順番から外した）。答えていた相談が分かれば、その id も残す */
export const recordStopped = (
  home: Pick<TwinHome, 'appendJsonl'>,
  ticket: string,
  consultationCommentId?: number,
): void =>
  appendMark(home, {
    ticket,
    kind: 'stopped',
    ...(consultationCommentId !== undefined ? { consultationCommentId } : {}),
  });

/** このチケットの、本人が実行を止めた印。「マージする」の持ち越しが、止めたあとは使われないように読む */
export const readStops = (
  home: Pick<TwinHome, 'readJsonl'>,
  ticket: string,
): { at: string; consultationCommentId?: number }[] =>
  readMarks(home)
    .filter((r) => r.ticket === ticket && r.kind === 'stopped')
    .map((r) => ({
      // 時刻の読めない印は、いつ止めたか分からないので、いつの答えにも効かせる（持ち越さない側に倒す）
      at: r.at ?? '9999-12-31T00:00:00Z',
      ...(r.consultationCommentId !== undefined
        ? { consultationCommentId: r.consultationCommentId }
        : {}),
    }));

/**
 * 自動で始め直してよい証拠があるか。このチケットの印のうち、最後（consumed を除く）が、この相談の id を持つ started のときだけ true。
 * 返答を投稿したあとに新しいコードが書く印なので、更新前の答えや、失われた印のファイルでは false になる（動かしてよいか分からないものを、勝手に動かさない）。
 * あとに stopped があれば、本人が止めたので false。手で始めた started（相談の id が無い）が最後でも false（手動の開始は自動で始め直さない）
 */
export function startedForAnswer(
  home: Pick<TwinHome, 'readJsonl'>,
  ticket: string,
  consultationCommentId: number,
): boolean {
  return lastAnswerStart(home, ticket) === consultationCommentId;
}

export function lastAnswerStart(
  home: Pick<TwinHome, 'readJsonl'>,
  ticket: string,
): number | undefined {
  const marks = readMarks(home);
  const last = marks.findLast(
    (r) => r.ticket === ticket && r.kind !== 'consumed',
  );
  if (last?.kind !== 'started' || last.consultationCommentId === undefined)
    return;
  const consumed = marks.some(
    (r) =>
      r.ticket === ticket &&
      r.kind === 'consumed' &&
      r.consultationCommentId === last.consultationCommentId,
  );
  return consumed ? undefined : last.consultationCommentId;
}
