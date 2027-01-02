import { CONSULT_LIMIT } from './view-state';
import type {
  RunState,
  Ticket,
  TicketAsk,
  TicketComment,
  TicketDetail,
} from '../shared/types';
import type { ConsultDetail } from './consultation-send';
import { currentEscalation, parseEscalation } from './escalation-view';
import { escalationAsk } from '../shared/escalation';
import { errorText } from './dom';
import { needsOwner, isWaiting } from './home';
import { byPriority } from '../shared/priority';
import { permitSignature } from '../shared/permit';
import { closedPrOf } from './closed-pr';
import {
  buildQueue,
  bundleKey,
  type Consultation,
  type QueueEntry,
  type QueueMemory,
} from './consultation-queue';

/**
 * 判断待ちの相談の、見出しとおすすめと、カードに出す中身（背景、選択肢、確認のコメント）を、getTicket 1 回で読む。
 * 見出しは詳細のコメントから作る（同じコメントをもう 1 度読まない）。判断待ちのものだけ読み、課題ごとに、
 * 更新日時が同じあいだは読み直さない（更新日時が変われば別の相談として扱う）。
 * getTicket は 1 件で gh を何度も起こし、GitHub の同時接続にも限りがあるので、同時に読むのは 3 件まで。全部は同時にしない
 */

const DETAIL_RETRY_MS = 5 * 60_000;
// 通常の PR 確認を待てる長さにし、時間を過ぎたら通常の順に戻す。
const FIRST_WAIT_MS = 1500;

export interface ConsultLoaderDeps {
  getTicket: (
    ticket: Ticket,
    onMerge: (reason: string) => void,
  ) => Promise<TicketDetail>;
  tickets: () => Ticket[];
  runState: () => RunState;
  /** 読み終えた（一覧を描き直す） */
  changed: () => void;
  /** 相談の中身を読めた（渡せなかった指摘を、返答の下書きに入れる） */
  loaded: (t: Ticket, escalation: TicketComment) => void;
}

export interface ConsultLoader {
  preload(ids: string[], warm: (id: string) => Promise<unknown>): void;
  homeQueue(
    memory: QueueMemory,
    answeredAlready: (t: Ticket) => boolean,
  ): Consultation[] | undefined;
  askOf(t: Ticket): TicketAsk | undefined;
  detailOf(t: Ticket): ConsultDetail | undefined;
  /** 更新日時が変わっていても、最後に読めた中身（答えを渡した相談を、読み直すまでの間、また出さないために使う） */
  lastDetailOf(t: Ticket): ConsultDetail | undefined;
  /** 中身を読めなかった理由（読めたか、まだ読んでいなければ undefined） */
  errorOf(t: Ticket): string | undefined;
  accept(d: TicketDetail): void;
  forget(t: Ticket): void;
  /** 右の面が読む課題は accept で受け取る */
  loadDetails(paneId?: string): void;
}

function askFor(d: ConsultDetail): QueueEntry['ask'] {
  const reason = d.escalation.marker?.attrs.reason;
  return {
    reason,
    options: d.parsed.options,
    blocked: d.permit ? permitSignature(d.permit) : d.parsed.blocked?.command,
    closedPr: closedPrOf(reason, d) !== undefined,
  };
}

export function createConsultLoader(deps: ConsultLoaderDeps): ConsultLoader {
  const asks = new Map<string, TicketAsk>();
  const details = new Map<string, ConsultDetail & { updatedAt: string }>();
  const detailFailures = new Map<
    string,
    { updatedAt: string; at: number; message: string }
  >();
  const mergeHints = new Map<string, { updatedAt: string; reason: string }>();
  const failureOf = (t: Ticket) => {
    const failed = detailFailures.get(t.id);
    return failed?.updatedAt === t.updatedAt ? failed : undefined;
  };
  // 読み始める前のものも含む（一覧を読み直すたびに、同じ課題を並べ直さない）
  const detailsLoading = new Map<string, Ticket>();
  const queue: Ticket[] = [];
  let running = 0;

  // 更新日時が変わって読み直しているあいだは、前の相談のまま組分けする（読み終わるまで行が別の組へ跳ばないように）
  const askOf = (t: Ticket): TicketAsk | undefined => asks.get(t.id);
  // 一覧より先に面で新しい版を読んだ場合も、その相談を使う。
  const newer = (a: string, b: string) => Date.parse(a) > Date.parse(b);
  const detailOf = (t: Ticket): ConsultDetail | undefined => {
    const d = details.get(t.id);
    return d && (d.updatedAt === t.updatedAt || newer(d.updatedAt, t.updatedAt))
      ? d
      : undefined;
  };

  let initial = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const queueNow = (
    memory: QueueMemory,
    answeredAlready: (t: Ticket) => boolean,
  ) => {
    const state = deps.runState();
    const entries: QueueEntry[] = [];
    let pendingMerge = false;
    let unknown = false;
    const unread: Ticket[] = [];
    for (const ticket of deps.tickets()) {
      if (!needsOwner(ticket, state)) continue;
      const d = detailOf(ticket);
      const hint = mergeHints.get(ticket.id);
      const merge =
        hint?.updatedAt === ticket.updatedAt ? hint.reason : undefined;
      const waiting =
        isWaiting(ticket, state, d?.escalation.id) && !answeredAlready(ticket);
      // 答え済みに見える課題も、コメント ID が違えば別の相談として先頭に来うる。
      if (!d && !failureOf(ticket)) {
        unread.push(ticket);
        if (merge && waiting) pendingMerge = true;
        else unknown = true;
      }
      if (!waiting) continue;
      entries.push({
        ticket,
        ask: d ? askFor(d) : { reason: merge ?? askOf(ticket)?.reason },
      });
    }
    entries.sort(
      (a, b) => Date.parse(a.ticket.updatedAt) - Date.parse(b.ticket.updatedAt),
    );
    const queue = buildQueue(entries, memory);
    // マージ同士が後でまとまっても、最上位の優先度・あとでの順を超えない。
    // 同順位では通常の相談が必ず先。マージ自体は閉じた PR とまとまりの確定を待つ。
    const first = queue[0];
    // まとまりの優先度は最上位の 1 件で決まる。未読に答え済みのように見える課題も含めて比べる。
    // 同じ種類の未読が先頭に加わり得る間は、件数と返答先を確定できない。
    const top = first?.tickets[0];
    const detail = top && detailOf(top);
    const next = queue[1];
    const fixed =
      top &&
      detail &&
      !first.deferred &&
      (!next || next.deferred || byPriority(top, next.tickets[0]!) < 0) &&
      unread.every((t) => byPriority(top, t) < 0) &&
      (!bundleKey({ ticket: top, ask: askFor(detail) }) ||
        unread.every((t) => t.kind !== top.kind));
    const ready =
      fixed ||
      (!unknown &&
        (!pendingMerge ||
          (first !== undefined &&
            first.group !== 'merge' &&
            first.tickets.every(detailOf))));
    return { queue, ready: ready || !queue.length };
  };

  const homeQueue: ConsultLoader['homeQueue'] = (memory, answeredAlready) => {
    const { queue, ready } = queueNow(memory, answeredAlready);
    if (!initial) return queue;
    if (ready) {
      clearTimeout(timer);
      initial = false;
      return queue;
    }
    timer ??= setTimeout(() => {
      initial = false;
      mergeHints.clear();
      deps.changed();
    }, FIRST_WAIT_MS);
    return undefined;
  };

  const save = (t: Ticket, d: TicketDetail) => {
    mergeHints.delete(t.id);
    asks.set(t.id, escalationAsk(d.comments) ?? { headline: '' });
    const escalation = currentEscalation(d.comments);
    if (!escalation) {
      details.delete(t.id);
      const message = '相談のコメントがありません';
      console.error(`[twin] 相談の中身を読めませんでした: ${t.id}`, message);
      detailFailures.set(t.id, {
        updatedAt: t.updatedAt,
        at: Date.now(),
        message,
      });
      return;
    }
    detailFailures.delete(t.id);
    deps.loaded(t, escalation);
    details.set(t.id, {
      updatedAt: t.updatedAt,
      escalation,
      parsed: parseEscalation(escalation.body),
      pullRequests: d.pullRequests,
      permit: d.permit,
      operations: d.operations,
      canOpenPullRequest: d.canOpenPullRequest,
    });
  };

  const read = (t: Ticket): Promise<void> =>
    deps
      .getTicket(t, (reason) => {
        if (!initial || detailsLoading.get(t.id) !== t) return;
        mergeHints.set(t.id, { updatedAt: t.updatedAt, reason });
        deps.changed();
      })
      .then((d) => {
        if (detailsLoading.get(t.id) !== t) return;
        save(t, d);
        deps.changed();
      })
      // 読めなくても、その相談は中身なしで 1 件ずつ出る（まとめない）。理由はカードに出し、ログにも残す
      .catch((e: unknown) => {
        if (detailsLoading.get(t.id) !== t) return;
        console.error(`[twin] 相談の中身を読めませんでした: ${t.id}`, e);
        mergeHints.delete(t.id);
        detailFailures.set(t.id, {
          updatedAt: t.updatedAt,
          at: Date.now(),
          message: errorText(e),
        });
        deps.changed();
      })
      .finally(() => {
        if (detailsLoading.get(t.id) === t) detailsLoading.delete(t.id);
      });

  const warming = new Set<string>();
  const pump = (): void => {
    for (;;) {
      // 今回も要る先読みは 1 枠に数える。外れた先読みに、今回の相談を待たせない。
      const warm = new Set(
        queue.map((t) => t.id).filter((id) => warming.has(id)),
      );
      if (running + warm.size >= CONSULT_LIMIT) return;
      const index = queue.findIndex((t) => !warming.has(t.id));
      if (index < 0) return;
      const t = queue.splice(index, 1)[0]!;
      if (detailsLoading.get(t.id) !== t) continue;
      if (!deps.tickets().some((x) => x.id === t.id)) {
        detailsLoading.delete(t.id);
        continue;
      }
      running++;
      void read(t).finally(() => {
        running--;
        pump();
      });
    }
  };

  return {
    preload(ids, warm) {
      for (const id of ids) {
        warming.add(id);
        void warm(id).finally(() => {
          warming.delete(id);
          pump();
        });
      }
    },
    homeQueue,
    askOf,
    detailOf,
    lastDetailOf: (t) => details.get(t.id),
    errorOf: (t) => failureOf(t)?.message,
    accept(d) {
      const { id, updatedAt } = d.ticket;
      const loading = detailsLoading.get(id);
      const listed = deps.tickets().find((t) => t.id === id);

      if (
        [listed, loading, details.get(id), detailFailures.get(id)].some(
          (t) => t && newer(t.updatedAt, updatedAt),
        )
      )
        return;
      // 同じ版の取得は継続する。古い版の応答だけが後から上書きしないようにする。
      if (loading && newer(updatedAt, loading.updatedAt))
        detailsLoading.delete(id);
      save(d.ticket, d);
    },
    forget(t) {
      details.delete(t.id);
      mergeHints.delete(t.id);
      detailFailures.delete(t.id);
    },
    loadDetails(paneId) {
      for (const t of deps.tickets()) {
        const failed = failureOf(t);
        if (
          // 答え済みに見えるチケットも読む。別の場所で出た新しい相談かどうかは、コメントを読まないと分からない
          t.id === paneId ||
          !needsOwner(t, deps.runState()) ||
          detailOf(t) ||
          detailsLoading.get(t.id)?.updatedAt === t.updatedAt ||
          (failed !== undefined && Date.now() - failed.at < DETAIL_RETRY_MS)
        )
          continue;
        detailFailures.delete(t.id);
        mergeHints.delete(t.id);
        detailsLoading.set(t.id, t);
        queue.push(t);
      }
      queue.sort(
        (a, b) =>
          byPriority(a, b) || Date.parse(a.updatedAt) - Date.parse(b.updatedAt),
      );
      pump();
    },
  };
}
