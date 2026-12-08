import type { PullRequest, Ticket } from '../shared/types';
import type { Escalation } from '../shared/escalation';
import type { ConversationDeps } from './conversation-view';
import { errorText } from './dom';
import type { ReplyFlow } from './reply-flow';
import { pendingReply, savePending, type KeyValueStore } from './review-store';
import {
  createReviewView,
  type ReviewConsult,
  type ReviewView,
} from './review-view';

/**
 * 「PR を見る」画面を、ダイヤの下の全面に出し入れする。画面は開くたびに 1 つ作り、閉じるまで作り直さない。
 * 開いているあいだは、ダイヤの路線図と右の面を隠すだけで、そのまま残す（戻ると、見ていた通りに戻る）
 */

export interface ReviewHostDeps {
  detailRoot: HTMLElement;
  /** 隠す（ダイヤの路線図と右の面） */
  diagramRoot: HTMLElement;
  tickets: () => Ticket[];
  consultFor: (t: Ticket) => ReviewConsult | undefined;
  flow: ReplyFlow;
  conversation: ConversationDeps;
  store: KeyValueStore;
  /** 開いた・閉じた（URL のハッシュを直す） */
  changed: () => void;
  /** 相談の面へ戻る（ダイヤのチケットの面） */
  toConsult: (id: string) => void;
}

export interface ReviewHost {
  open(id: string): Promise<void>;
  close(): void;
  isOpen(): boolean;
  /** その相談の、分身の一言と数える行が、いま画面に出ているか */
  isShown(key: string): boolean;
  refresh(): void;
  /** 実行が止まった。変更の先頭のコミットが変わっていれば、読み直す */
  ran(id: string): void;
  /** 打った文の返答を渡し終えた。覚えていた指摘は、役目を終える */
  answered(id: string): void;
  /** 相談が出たとき、渡せなかった指摘を返答の下書きに入れる（相談ごとに 1 度。書きかけの下書きは上書きしない） */
  surface(
    ticketId: string,
    key: string,
    options: readonly Escalation['options'][number][],
    reason: string | undefined,
  ): boolean;
}

/** 作業ブランチの PR のうち、まだ見る意味のあるもの（開いている、下書き）を先に */
export const prToReview = (
  prs: readonly PullRequest[],
): PullRequest | undefined =>
  prs.find((p) => p.state === 'open' || p.state === 'draft') ?? prs[0];

export function createReviewHost(deps: ReviewHostDeps): ReviewHost {
  const { detailRoot, diagramRoot, flow, store } = deps;
  let current: { id: string; view: ReviewView } | undefined;
  let opening: string | undefined;
  const surfaced = new Set<string>();

  const ticketOf = (id: string) => deps.tickets().find((t) => t.id === id);

  async function open(id: string): Promise<void> {
    if (current?.id === id || opening === id) return;
    const ticket = ticketOf(id);
    if (!ticket) return;
    close();
    opening = id;
    // PR の番号と題は、いまの Issue と PR から読む（読めなくても、変更は見られる）
    const detail = await window.twin.getTicket(id).catch((e: unknown) => {
      console.error(`[twin] PR を読めませんでした: ${id}`, errorText(e));
      return undefined;
    });
    if (opening !== id) return;
    opening = undefined;
    const view = createReviewView({
      ticket,
      pr: prToReview(detail?.pullRequests ?? []),
      load: () => window.twin.ticketDiff(id),
      consult: () => {
        const t = ticketOf(id);
        return t ? deps.consultFor(t) : undefined;
      },
      flow,
      conversation: deps.conversation,
      store,
      back: close,
      toConsult: () => {
        close();
        deps.toConsult(id);
      },
    });
    current = { id, view };
    diagramRoot.hidden = true;
    detailRoot.append(view.root);
    deps.changed();
  }

  function close(): void {
    opening = undefined;
    if (!current) return;
    current.view.dispose();
    current.view.root.remove();
    current = undefined;
    diagramRoot.hidden = false;
    deps.changed();
  }

  return {
    open,
    close,
    isOpen: () => current !== undefined,
    isShown(key) {
      const t = current && ticketOf(current.id);
      return Boolean(t && deps.consultFor(t)?.target.key === key);
    },
    refresh: () => current?.view.refresh(),
    ran: (id) => {
      if (current?.id === id) void current.view.reload(true);
    },
    answered(id) {
      // 開いている画面は、自分が渡した指摘だけを外す。画面の外で答えた（相談の返答欄に入れた指摘を送った）ときは、すべて役目を終える
      if (current?.id === id) current.view.answered();
      else savePending(store, id, []);
    },
    surface(ticketId, key, options, reason) {
      if (surfaced.has(key)) return false;
      const text = pendingReply(store, ticketId, options, reason);
      if (!text) return false;
      surfaced.add(key);
      if (flow.draft(key)) return false;
      flow.setDraft(key, text);
      return true;
    },
  };
}
