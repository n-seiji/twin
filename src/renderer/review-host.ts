import type { PullRequest, Ticket, TicketDetail } from '../shared/types';
import type { Escalation } from '../shared/escalation';
import type { TicketDiffResult } from '../shared/ticket-diff';
import type { ConversationDeps } from './conversation-view';
import { errorText } from './dom';
import type { ReplyFlow } from './reply-flow';
import { fixOption, sentComments } from './review-send';
import {
  loadPending,
  pendingReply,
  savePending,
  type KeyValueStore,
} from './review-store';
import type { ReviewConsult, ReviewDeps, ReviewView } from './review-view';

/**
 * 「PR を見る」画面を、ダイヤの下の全面に出し入れする。画面は開くたびに 1 つ作り、閉じるまで作り直さない。
 * 開いているあいだは、ダイヤの路線図と右の面を隠すだけで、そのまま残す（戻ると、見ていた通りに戻る）。
 * 指摘を渡す流れ（数える、取り消す、渡す）は、打った場所（この画面）の入力の真上だけで進む。この画面を離れたら、その場で取り消す
 */

export interface ReviewHostDeps {
  detailRoot: HTMLElement;
  /** 隠す（ダイヤの路線図と右の面） */
  diagramRoot: HTMLElement;
  tickets: () => Ticket[];
  /** ダイヤで選んでいるチケット（開くのを待っているあいだに、別のチケットが選ばれたら、開かない） */
  selected: () => string | undefined;
  consultFor: (t: Ticket) => ReviewConsult | undefined;
  flow: ReplyFlow;
  conversation: ConversationDeps;
  store: KeyValueStore;
  /** PR の番号と題を読む（読めなくても、変更は見られる） */
  getTicket: (id: string) => Promise<Pick<TicketDetail, 'pullRequests'>>;
  load: (id: string) => Promise<TicketDiffResult>;
  openGitHub: (url: string) => void;
  /** 画面を作る（画面は document に触るので、host の試験では作り物を渡す） */
  createView: (deps: ReviewDeps) => ReviewView;
  /** その要素が、いま本人の目に見えているか */
  onScreen: (node: HTMLElement | undefined) => boolean;
  /** 開いた・閉じた（URL のハッシュを直す） */
  changed: () => void;
  /** 相談の面へ戻る（ダイヤのチケットの面） */
  toConsult: (id: string) => void;
}

export interface ReviewHost {
  open(id: string): Promise<void>;
  close(): void;
  isOpen(): boolean;
  /** この画面で、その相談の指摘の入力と、数える行が、いま見えているか */
  isShown(key: string): boolean;
  refresh(): void;
  /** 実行が止まった。変更の先頭のコミットが変わっていれば、読み直す */
  ran(id: string): void;
  /**
   * 打った文の返答を渡し終えた（key はその相談、text は渡した文）。その文に入っていた指摘だけが役目を終える。
   * 文に入っていない指摘（渡している間に足した、別の返答だった）は残す。何か外したら true。
   * 返答を渡すと実行が始まり、返事より先に実行の知らせが届くので、そのときにはもう相談は「待っている」ものではなくなっている。
   * 指摘を渡せる選択肢の番号は、相談を見ているあいだに控えたものを使う
   */
  answered(id: string, key: string, text: string): boolean;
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
  /** 相談（鍵）ごとの、指摘を渡せる選択肢の番号。見ていたあいだに控える */
  const fixOptions = new Map<string, number>();
  const note = (c: ReviewConsult | undefined) => {
    if (c?.optionNumber !== undefined)
      fixOptions.set(c.target.key, c.optionNumber);
    return c;
  };

  const ticketOf = (id: string) => deps.tickets().find((t) => t.id === id);

  async function open(id: string): Promise<void> {
    if (current?.id === id || opening === id) return;
    const ticket = ticketOf(id);
    if (!ticket) return;
    close();
    // ほかの場所（ホーム、チケットの面）で数えていた返答は、この画面では渡さない
    flow.leave();
    opening = id;
    const detail = await deps.getTicket(id).catch((e: unknown) => {
      console.error(`[twin] PR を読めませんでした: ${id}`, errorText(e));
      return undefined;
    });
    // 読んでいるあいだに、閉じた・別のチケットを選んだなら、開かない（URL のハッシュと別のチケットを出さない）
    if (opening !== id) return;
    opening = undefined;
    if (deps.selected() !== id) return;
    const view = deps.createView({
      ticket,
      pr: prToReview(detail?.pullRequests ?? []),
      load: () => deps.load(id),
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
      openGitHub: deps.openGitHub,
    });
    current = { id, view };
    diagramRoot.hidden = true;
    detailRoot.append(view.root);
    deps.changed();
  }

  function close(): void {
    opening = undefined;
    if (!current) return;
    // 数えている返答は、この画面の入力の真上でだけ渡す。画面が無くなるので、その場で取り消す（ほかの画面へ引き継がない）
    flow.leave();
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
      return Boolean(
        t &&
        current &&
        note(deps.consultFor(t))?.target.key === key &&
        deps.onScreen(current.view.input),
      );
    },
    refresh() {
      const t = current && ticketOf(current.id);
      if (t) note(deps.consultFor(t));
      current?.view.refresh();
    },
    ran: (id) => {
      if (current?.id === id) void current.view.reload(true);
    },
    answered(id, key, text) {
      const ticket = ticketOf(id);
      const option =
        fixOptions.get(key) ??
        (ticket ? deps.consultFor(ticket)?.optionNumber : undefined);
      if (option === undefined) return false;
      const view = current?.id === id ? current.view : undefined;
      const pending = view ? view.comments() : loadPending(store, id);
      const ids = sentComments(pending, option, text);
      if (!ids.length) return false;
      if (view) view.removeSent(ids);
      else
        savePending(
          store,
          id,
          pending.filter((c) => !ids.includes(c.id)),
        );
      return true;
    },
    surface(ticketId, key, options, reason) {
      const fix = fixOption(options, reason)?.number;
      if (fix !== undefined) fixOptions.set(key, fix);
      if (surfaced.has(key)) return false;
      // 初めて見たときだけ。そのとき指摘が無ければ、あとから溜めた指摘は画面から渡す（読み直しのたびに下書きへ入れると、二重になる）
      surfaced.add(key);
      const text = pendingReply(store, ticketId, options, reason);
      if (!text) return false;
      if (flow.draft(key)) return false;
      flow.setDraft(key, text);
      return true;
    },
  };
}
