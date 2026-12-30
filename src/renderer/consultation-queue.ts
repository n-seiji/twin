import {
  askGroupOf,
  isBundlableReason,
  type AskGroup,
} from '../shared/ask-group';
import { byPriority, priorityRank } from '../shared/priority';
import type { Ticket } from '../shared/types';

// 本人の判断待ちのチケットを、1 つずつ来る相談の列にする。DOM にも通信にも依存しない純粋な関数。
// まとめ方と順番は、モデルを呼ばずに決めている。モデルで優先度を判断させるなら、下の comesBefore の代わりに
// 「相談の列 → 並べ替えた列」を返す関数をここへ差し込む（入力は Consultation の tickets と group で足りる）。

export interface AskOption {
  number: number;
  text: string;
  /** 「選ぶと」の文。選ぶとどうなるか */
  consequence: string;
  recommended: boolean;
  /** おすすめが分身の報告に基づくとき 'twin' */
  recommendedBy?: 'twin';
  /** 本人に手を動かして貼ってもらう、書いてもらう案。まとめた相談では選べない */
  needsInput: boolean;
}

/** 読めた相談。options が無いのは、相談の中身（選択肢）をまだ読めていないとき */
export interface QueueAsk {
  reason?: string;
  options?: AskOption[];
  /** ガードが止めた操作の生のコマンド（許可の確認だけ） */
  blocked?: string;
  /** 閉じた PR のマージ確認（closed-pr.ts の closedPrOf が決める） */
  closedPr?: boolean;
}

export interface QueueEntry {
  ticket: Ticket;
  /** 相談をまだ読めていなければ undefined */
  ask?: QueueAsk;
}

export interface Consultation {
  /** 含むチケットの id（並べ替えたもの）をつないだもの。同じまとまりなら同じ */
  id: string;
  tickets: Ticket[];
  group: AskGroup;
  /** 閉じた PR のマージ確認のまとまり。マージを聞くのではなく、チケットの片付けを聞く */
  closed: boolean;
  /** まとまりの共通の選択肢。読めていなければ undefined */
  options?: AskOption[];
  /** 列のこの位置にいる理由。画面に出す */
  why: string;
  deferred: boolean;
}

interface Mark {
  id: string;
  updatedAt: string;
}

/** 画面を開いているあいだだけ覚える。チケットの更新日時が変わったら、その印は無かったことになる */
export interface QueueMemory {
  /** あとでにしたチケット。先にあとでにしたものが先 */
  deferred: Mark[];
  /** まとめから外したチケット */
  separate: Mark[];
}

export const EMPTY_MEMORY: QueueMemory = { deferred: [], separate: [] };

const mark = (t: Pick<Ticket, 'id' | 'updatedAt'>): Mark => ({
  id: t.id,
  updatedAt: t.updatedAt,
});
const without = (marks: Mark[], ids: Set<string>) =>
  marks.filter((m) => !ids.has(m.id));

/** この相談をあとでにする。列の後ろに回り、ほかのあとでの相談のあとで戻ってくる */
export function deferConsultation(
  mem: QueueMemory,
  c: Pick<Consultation, 'tickets'>,
): QueueMemory {
  const ids = new Set(c.tickets.map((t) => t.id));
  return {
    ...mem,
    deferred: [...without(mem.deferred, ids), ...c.tickets.map(mark)],
  };
}

/** まとめから外す。それぞれ単独の相談になる */
export function separateTickets(
  mem: QueueMemory,
  tickets: Pick<Ticket, 'id' | 'updatedAt'>[],
): QueueMemory {
  const ids = new Set(tickets.map((t) => t.id));
  return {
    ...mem,
    separate: [...without(mem.separate, ids), ...tickets.map(mark)],
  };
}

/** 印の位置。いまのチケットのものでなければ（更新日時が変わっていれば）-1 */
const markIndex = (marks: Mark[], t: Ticket): number =>
  marks.findIndex((m) => m.id === t.id && m.updatedAt === t.updatedAt);

/**
 * まとめてよい条件。本人が同じものを読んで同じ答えを出すものだけを、1 つにする。変えるときはここだけ直す。
 * 同じ: 相談の種類の組、reason、チケットの種類、選択肢のすべて（番号、文、「選ぶと」、入力が要るか）、おすすめの選択肢。
 * 許可の確認は、止めた操作の生のコマンドも同じであること。
 * まとめない: 相談を読めていない、reason が無い、reason がまとめてよい側でない（REASON_POLICY。文面をモデルが書くもの）、
 * おすすめが無い、おすすめが貼る欄を要る案、許可の確認で止めた操作を読めていない。
 * （貼る欄や書く欄が要る案は、まとめた相談では選べないだけで、まとめることは妨げない。例: マージの確認の「直してほしい点を書く」）
 * 閉じた PR のマージ確認は、選択肢（マージ）を出さず片付けを聞くので、選択肢やおすすめに関わらず、種類が同じなら 1 つにまとめる。
 * 開いている PR のマージ確認とは、鍵が違うので同じまとまりに入らない。
 * 戻り値は、まとめてよいもの同士なら同じになる鍵。まとめない場合は undefined
 */
export function bundleKey(e: QueueEntry): string | undefined {
  const { ask, ticket } = e;
  if (ask?.closedPr) return JSON.stringify(['closed-pr', ticket.kind ?? null]);
  if (!ask?.reason || !isBundlableReason(ask.reason) || !ask.options?.length)
    return undefined;
  const recommended = ask.options.find((o) => o.recommended);
  if (!recommended || recommended.needsInput) return undefined;
  const group = askGroupOf(ask.reason);
  if (group === 'permission' && !ask.blocked) return undefined;
  return JSON.stringify([
    group,
    ask.reason,
    ticket.kind ?? null,
    [...ask.options]
      .sort((a, b) => a.number - b.number)
      .map((o) => [o.number, o.text, o.consequence, o.needsInput]),
    recommended.number,
    recommended.recommendedBy ?? null,
    group === 'permission' ? ask.blocked : null,
  ]);
}

/** 答えるまで進まない相談（止まった、許可が要る）はマージの確認より先。マージは、作業がもう済んでいる */
const askClass = (g: AskGroup): number => (g === 'merge' ? 1 : 0);

const WHY = {
  stuck: '分身が止まっています',
  permission: '分身が許可を待っています',
  merge: '作業は終わっていて、あとは確認だけです',
  deferred: 'あとに回していたものです',
  oldest: 'いちばん長く待っています',
  bundle: (n: number) => `${n} 件まとめて答えられます`,
} as const;

/** 優先度が先頭に置いた理由。priorityRank の 0（急ぎ・大事）、1（大事）、2（急ぎ）の順 */
const WHY_PRIORITY = [
  '急ぎで大事なものです',
  '大事なものです',
  '急ぎのものです',
] as const;

interface Draft {
  tickets: Ticket[];
  group: AskGroup;
  closed: boolean;
  options?: AskOption[];
  /** あとでにした順の番号。にしていなければ -1 */
  deferredAt: number;
  since: number;
  /** まとめたチケットのうち、いちばん高い優先度の順位（小さいほど先） */
  rank: number;
}

/**
 * 並べ方。a が b より前なら負。上から順に決める:
 * 1. あとでにしていないものが先（あとでにしたものは、にした順に後ろ）
 * 2. 優先度が高い（急ぎ・大事 → 大事 → 急ぎ → どちらでもない → 未設定。まとめた相談は、中でいちばん高いもの）
 * 3. 止まった・許可が要るものが、マージの確認より先（答えるまで何も進まないので）
 * 4. 一度に進むチケットが多い方が先（1 回の返事で動くものが多い方が、本人の手間が少ない）
 * 5. 待たせている時間が長い（更新が古い）方が先
 * 同点は呼び出し側の順のまま（Array.prototype.sort は安定）
 */
function comesBefore(a: Draft, b: Draft): number {
  if (a.deferredAt < 0 !== b.deferredAt < 0) return a.deferredAt < 0 ? -1 : 1;
  if (a.deferredAt >= 0) return a.deferredAt - b.deferredAt;
  return (
    a.rank - b.rank ||
    askClass(a.group) - askClass(b.group) ||
    b.tickets.length - a.tickets.length ||
    (a.since < b.since ? -1 : a.since > b.since ? 1 : 0)
  );
}

/**
 * a がこの位置にいる理由。列ぜんたいで本当のものだけを言う。
 * 優先度が、あとに続くどの相談（あとでにしていないもの）よりも高いときは、その優先度（急ぎ・大事に限る）。
 * 「N 件まとめて」は、あとに続くどの相談（あとでにしていないもの）よりも件数が多いとき、
 * 「いちばん長く待っています」は、ほかのどの相談（あとでにしていないもの）よりも待たせているとき。どちらでもなければ種類の理由
 */
function whyBefore(a: Draft, all: Draft[], index: number): string {
  if (a.deferredAt >= 0) return WHY.deferred;
  const own =
    a.group === 'merge'
      ? WHY.merge
      : a.group === 'permission'
        ? WHY.permission
        : WHY.stuck;
  const later = all.slice(index + 1).filter((d) => d.deferredAt < 0);
  // 優先度が決め手のとき（あとに続くどれよりも高い）は、種類の理由より先にそれを言う
  const why = WHY_PRIORITY[a.rank];
  if (why && later.length && later.every((d) => a.rank < d.rank)) return why;
  const sameClass = later.filter(
    (d) => askClass(d.group) === askClass(a.group),
  );
  if (
    sameClass.length &&
    sameClass.every((d) => a.tickets.length > d.tickets.length)
  )
    return WHY.bundle(a.tickets.length);
  const others = all.filter((d) => d !== a && d.deferredAt < 0);
  if (others.length && others.every((d) => a.since < d.since))
    return WHY.oldest;
  return own;
}

export function buildQueue(
  entries: QueueEntry[],
  mem: QueueMemory,
): Consultation[] {
  // あとでにしているかどうかが違うものは、同じ相談にしない（戻ってきた 1 件が、あとでのまとまりに埋もれないように）
  const drafts: Draft[] = [];
  const byKey = new Map<string, Draft>();
  for (const e of entries) {
    const deferIdx = markIndex(mem.deferred, e.ticket);
    const key =
      markIndex(mem.separate, e.ticket) >= 0 ? undefined : bundleKey(e);
    const slot = key === undefined ? undefined : `${deferIdx >= 0}:${key}`;
    const existing = slot === undefined ? undefined : byKey.get(slot);
    // 読めない日時は、いちばん新しい（待たせていない）ものとして並べる（比較が崩れないように）
    const since = Date.parse(e.ticket.updatedAt) || Number.POSITIVE_INFINITY;
    if (existing) {
      existing.tickets.push(e.ticket);
      existing.since = Math.min(existing.since, since);
      existing.rank = Math.min(existing.rank, priorityRank(e.ticket.priority));
      existing.deferredAt = Math.min(existing.deferredAt, deferIdx);
      continue;
    }
    const draft: Draft = {
      tickets: [e.ticket],
      group: askGroupOf(e.ask?.reason),
      closed: e.ask?.closedPr === true,
      options: e.ask?.options,
      deferredAt: deferIdx,
      since,
      rank: priorityRank(e.ticket.priority),
    };
    drafts.push(draft);
    if (slot !== undefined) byKey.set(slot, draft);
  }
  drafts.sort(comesBefore);
  return drafts.map((d, i) => ({
    id: d.tickets
      .map((t) => t.id)
      .sort()
      .join(' '),
    // まとめて答えるときの順（1 件ずつ実行されるので、先に答えたものが先に動く）も、優先度の高い順
    tickets: d.tickets.toSorted(byPriority),
    group: d.group,
    closed: d.closed,
    options: d.options,
    why: whyBefore(d, drafts, i),
    deferred: d.deferredAt >= 0,
  }));
}

/**
 * 先頭に置く相談を決めた鍵のものに固定する（その相談が列に無ければ、そのまま）。
 * 本人が文を打って渡す前の 5 秒のあいだに、一覧の読み直しで別の相談が先頭に出て、数えているものが見えなくなるのを防ぐ
 */
export function pinFirst<T>(
  queue: T[],
  key: string | undefined,
  keyOf: (item: T) => string | undefined,
): T[] {
  if (!key) return queue;
  const at = queue.findIndex((item) => keyOf(item) === key);
  if (at <= 0) return queue;
  return [queue[at] as T, ...queue.slice(0, at), ...queue.slice(at + 1)];
}
