import type {
  RunState,
  Ticket,
  TicketAsk,
  TicketComment,
} from '../shared/types';
import type { ConsultDetail } from './consultation-send';
import { currentEscalation, parseEscalation } from './escalation-view';
import { errorText } from './dom';
import { headlineDue, needsOwner } from './home';

/**
 * 判断待ちの相談の、見出しとおすすめ（一覧のあとで 1 件ずつ）と、カードに出す中身（背景、選択肢、確認のコメント）を読む。
 * 詳細を読まないと分からないので、判断待ちのものだけ読む。課題ごとに、更新日時が同じあいだは読み直さない
 * （更新日時が変われば別の相談として扱う）。getTicket は PR や checks まで読むので、並べて呼ばず 1 件ずつ
 */

const DETAIL_RETRY_MS = 5 * 60_000;

export interface ConsultLoaderDeps {
  tickets: () => Ticket[];
  runState: () => RunState;
  /** 読み終えた（一覧を描き直す） */
  changed: () => void;
  /** 相談の中身を読めた（渡せなかった指摘を、返答の下書きに入れる） */
  loaded: (t: Ticket, escalation: TicketComment) => void;
}

export interface ConsultLoader {
  askOf(t: Ticket): TicketAsk | undefined;
  detailOf(t: Ticket): ConsultDetail | undefined;
  /** 更新日時が変わっていても、最後に読めた中身（答えを渡した相談を、読み直すまでの間、また出さないために使う） */
  lastDetailOf(t: Ticket): ConsultDetail | undefined;
  /** 中身を読めなかった理由（読めたか、まだ読んでいなければ undefined） */
  errorOf(t: Ticket): string | undefined;
  /** 読み直す相談の記憶を先に捨てる（一覧の更新日時が同じあいだは読み直さないため） */
  forget(t: Ticket): void;
  loadHeadlines(): void;
  loadDetails(): void;
}

export function createConsultLoader(deps: ConsultLoaderDeps): ConsultLoader {
  const asks = new Map<string, { updatedAt: string; ask: TicketAsk }>();
  const headlinesLoading = new Set<string>();
  // 読めなかった課題は、5 分は読みに行かない（読めない課題を、一覧を読み直すたびに試さない）
  const headlineFailures = new Map<string, number>();
  const details = new Map<string, ConsultDetail & { updatedAt: string }>();
  const detailFailures = new Map<string, { at: number; message: string }>();
  const detailsLoading = new Set<string>();
  let detailChain: Promise<unknown> = Promise.resolve();

  // 更新日時が変わって読み直しているあいだは、前の相談のまま組分けする（読み終わるまで行が別の組へ跳ばないように）
  const askOf = (t: Ticket): TicketAsk | undefined => asks.get(t.id)?.ask;
  const detailOf = (t: Ticket): ConsultDetail | undefined => {
    const d = details.get(t.id);
    return d?.updatedAt === t.updatedAt ? d : undefined;
  };

  return {
    askOf,
    detailOf,
    lastDetailOf: (t) => details.get(t.id),
    errorOf: (t) => detailFailures.get(t.id)?.message,
    forget(t) {
      details.delete(t.id);
      detailFailures.delete(t.id);
    },
    loadHeadlines() {
      for (const t of deps.tickets()) {
        const key = `${t.id}@${t.updatedAt}`;
        if (
          headlinesLoading.has(key) ||
          !headlineDue(
            t,
            asks.get(t.id)?.updatedAt,
            headlineFailures.get(t.id),
            Date.now(),
          )
        )
          continue;
        headlinesLoading.add(key);
        void window.twin
          .ticketAsk(t.id)
          .then(
            (ask) => {
              headlineFailures.delete(t.id);
              asks.set(t.id, { updatedAt: t.updatedAt, ask });
              deps.changed();
            },
            // 見出しが無くても、行は題だけで使える
            () => headlineFailures.set(t.id, Date.now()),
          )
          .finally(() => headlinesLoading.delete(key));
      }
    },
    loadDetails() {
      for (const t of deps.tickets()) {
        const failed = detailFailures.get(t.id);
        if (
          // 答え済みに見えるチケットも読む。別の場所で出た新しい相談かどうかは、コメントを読まないと分からない
          !needsOwner(t, deps.runState()) ||
          detailOf(t) ||
          detailsLoading.has(t.id) ||
          (failed !== undefined && Date.now() - failed.at < DETAIL_RETRY_MS)
        )
          continue;
        detailsLoading.add(t.id);
        detailChain = detailChain.then(() =>
          window.twin
            .getTicket(t.id)
            .then((d) => {
              const escalation = currentEscalation(d.comments);
              if (!escalation) throw new Error('相談のコメントがありません');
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
              deps.changed();
            })
            // 読めなくても、その相談は中身なしで 1 件ずつ出る（まとめない）。理由はカードに出し、ログにも残す
            .catch((e: unknown) => {
              console.error(`[twin] 相談の中身を読めませんでした: ${t.id}`, e);
              detailFailures.set(t.id, {
                at: Date.now(),
                message: errorText(e),
              });
              deps.changed();
            })
            .finally(() => detailsLoading.delete(t.id)),
        );
      }
    },
  };
}
