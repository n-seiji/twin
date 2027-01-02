import type { PullRequest, Ticket, TicketDetail } from '../shared/types';
import { currentEscalation, type Escalation } from '../shared/escalation';
import type { TicketDiffResult } from '../shared/ticket-diff';
import type { ConversationDeps } from './conversation-view';
import { errorText } from './dom';
import type { ReplyFlow } from './reply-flow';
import { prToReview, type ReviewPreview } from './review-entry';
import { fixOption, sentComments } from './review-send';
import {
  loadPending,
  pendingReply,
  savePending,
  type KeyValueStore,
} from './review-store';
import type { ReviewConsult, ReviewDeps, ReviewView } from './review-view';

/**
 * 「PR を見る」画面を、チケットの一覧の下の全面に出し入れする。画面は開くたびに 1 つ作り、閉じるまで作り直さない。
 * 開いているあいだは、チケットの一覧と右の面を隠すだけで、そのまま残す（戻ると、見ていた通りに戻る）。
 * 指摘を渡す流れ（数える、取り消す、渡す）は、打った場所（この画面）の入力の真上だけで進む。この画面を離れたら、その場で取り消す
 */

export interface ReviewHostDeps {
  detailRoot: HTMLElement;
  /** 隠す（チケットの一覧と右の面） */
  listRoot: HTMLElement;
  tickets: () => Ticket[];
  /** 一覧で選んでいるチケット（開くのを待っているあいだに、別のチケットが選ばれたら、開かない） */
  selected: () => string | undefined;
  consultFor: (t: Ticket) => ReviewConsult | undefined;
  flow: ReplyFlow;
  conversation: ConversationDeps;
  store: KeyValueStore;
  /** PR の番号と題を読む（読めなくても、変更は見られる） */
  getTicket: (id: string) => Promise<TicketDetail>;
  load: (id: string) => Promise<TicketDiffResult>;
  openGitHub: (url: string) => void;
  /** 画面を作る（画面は document に触るので、host の試験では作り物を渡す） */
  createView: (deps: ReviewDeps) => ReviewView;
  /** その要素が、いま本人の目に見えているか */
  onScreen: (node: HTMLElement | undefined) => boolean;
  /** 開いた・閉じた（URL のハッシュを直す） */
  changed: () => void;
  /** 相談の面へ戻る（チケットの面） */
  toConsult: (id: string) => void;
}

export interface ReviewHost {
  open(id: string, visible?: ReviewPreview, onBack?: () => void): Promise<void>;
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

function checkReview(
  detail: TicketDetail,
  shown: PullRequest | undefined,
  pr: PullRequest | undefined,
  head: string | undefined,
) {
  if (detail.pullRequestErrors.length)
    return 'PR を確認できませんでした。読み直してください。';
  if (shown && !pr) return 'PR が見つからないため、指摘は渡せません。';
  if (pr && pr.state !== 'open' && pr.state !== 'draft')
    return 'この PR は閉じています。';
  if (!head) return '差分の確認が済むまで指摘は渡せません。';
  const asked = currentEscalation(detail.comments)?.marker?.attrs?.head;
  if (asked && asked !== head)
    return '相談が指している版と違うため、指摘は渡せません。';
  if (pr && pr.head !== head)
    return 'PR とこの差分の先頭が違うため、指摘は渡せません。';
  return undefined;
}

export function createReviewHost(deps: ReviewHostDeps): ReviewHost {
  const { detailRoot, listRoot, flow, store } = deps;
  let current:
    | { id: string; view: ReviewView; consult: () => ReviewConsult | undefined }
    | undefined;
  const surfaced = new Set<string>();
  /** 相談（鍵）ごとの、指摘を渡せる選択肢の番号。見ていたあいだに控える */
  const fixOptions = new Map<string, number>();
  const note = (c: ReviewConsult | undefined) => {
    if (c?.optionNumber !== undefined)
      fixOptions.set(c.target.key, c.optionNumber);
    return c;
  };

  const ticketOf = (id: string) => deps.tickets().find((t) => t.id === id);

  async function open(
    id: string,
    visible?: ReviewPreview,
    onBack?: () => void,
  ): Promise<void> {
    if (current?.id === id || deps.selected() !== id) return;
    const ticket = visible?.ticket ?? ticketOf(id);
    if (ticket?.id !== id) return;
    close();
    flow.leave();

    const shown = prToReview(ticket.repo, visible?.pullRequests ?? []);
    let pr = shown;
    let confirmed: TicketDetail | undefined;
    let head: string | undefined;
    let seq = 0;
    let notice: string | undefined;
    let changed: string | undefined;
    const currentConsult = () => {
      const t = ticketOf(id);
      return t ? deps.consultFor(t) : undefined;
    };
    const consult = () => {
      if (
        !confirmed ||
        !head ||
        notice ||
        current?.view !== view ||
        deps.selected() !== id ||
        confirmed.ticket.id !== id ||
        confirmed.ticket.state !== 'open' ||
        !confirmed.ticket.needsHuman
      )
        return;
      const c = currentConsult();
      if (!c || c.target.closedPr) return;
      const question = currentEscalation(confirmed.comments);
      if (
        question?.id !== c.target.consultationId ||
        confirmed.ticket.answeredConsultation === question.id
      )
        return;
      return c;
    };

    // 差分は GitHub の応答を待たずに描く。読み直すたびに、両方が同じ版だと分かるまで返答を止める。
    const load = async () => {
      flow.leave();
      const mine = ++seq;
      const stale = () =>
        mine !== seq || current?.view !== view || deps.selected() !== id;
      confirmed = undefined;
      head = undefined;
      notice = 'PR と差分を確認しています…';
      view.refresh();
      void deps.getTicket(id).then(
        (detail) => {
          if (stale()) return;
          confirmed = detail;
          const next = prToReview(ticket.repo, detail.pullRequests);
          changed =
            pr && next && (next.repo !== pr.repo || next.number !== pr.number)
              ? `対象が ${next.repo} の PR #${next.number} に変わりました。`
              : undefined;
          pr = next;
          notice = checkReview(detail, shown, pr, head);
          view.refresh(true);
        },
        (e: unknown) => {
          if (stale()) return;
          console.error(`[twin] PR を読めませんでした: ${id}`, errorText(e));
          notice = 'PR を確認できませんでした。読み直してください。';
          view.refresh(true);
        },
      );
      const result = await deps.load(id);
      if (!stale()) {
        head = result.ok ? result.diff.head : undefined;
        if (confirmed) notice = checkReview(confirmed, shown, pr, head);
      }
      return result;
    };

    const view: ReviewView = deps.createView({
      ticket,
      get pr() {
        return pr;
      },
      get notice() {
        return [changed, notice].filter(Boolean).join(' ') || undefined;
      },
      load,
      consult,
      isMerge: () => currentConsult()?.isMerge ?? false,
      flow,
      conversation: deps.conversation,
      store,
      back: () => {
        close();
        onBack?.();
      },
      toConsult: () => {
        close();
        deps.toConsult(id);
      },
      openGitHub: deps.openGitHub,
    });
    current = { id, view, consult };
    listRoot.hidden = true;
    detailRoot.append(view.root);
    deps.changed();
    await view.reload(true);
  }

  function close(): void {
    if (!current) return;
    // 数えている返答は、この画面の入力の真上でだけ渡す。画面が無くなるので、その場で取り消す（ほかの画面へ引き継がない）
    flow.leave();
    current.view.dispose();
    current.view.root.remove();
    current = undefined;
    listRoot.hidden = false;
    deps.changed();
  }

  return {
    open,
    close,
    isOpen: () => current !== undefined,
    isShown(key) {
      return Boolean(
        current &&
        note(current.consult())?.target.key === key &&
        deps.onScreen(current.view.input),
      );
    },
    refresh() {
      note(current?.consult());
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
