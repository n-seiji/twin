import { askGroupOf } from '../shared/ask-group';
import type { Ticket } from '../shared/types';
import { closedPrOf } from './closed-pr';
import { replyTarget, type ConsultDeps } from './consult-view';
import type { ConsultDetail } from './consultation-send';
import type { ConversationDeps } from './conversation-view';
import { onScreen } from './on-screen';
import type { ReplyFlow } from './reply-flow';
import { createReviewHost, type ReviewHost } from './review-host';
import { fixOption } from './review-send';
import { createReviewView, type ReviewConsult } from './review-view';

/** 「PR を見る」画面を、チケットの一覧と相談（tickets.ts）につなぐ。画面と host は、ここの deps だけを通して一覧の状態を見る */

export interface ReviewWiring {
  detailRoot: HTMLElement;
  listRoot: HTMLElement;
  tickets: () => Ticket[];
  selected: () => string | undefined;
  /** 本人の答えを待っていて、まだ答えていない相談か */
  waiting: (t: Ticket) => boolean;
  detailOf: (t: Ticket) => ConsultDetail | undefined;
  consult: ConsultDeps;
  flow: ReplyFlow;
  conversation: ConversationDeps;
  /** 開いた・閉じた */
  changed: () => void;
  /** 相談の面（チケットの面の、相談の頭）へ戻る */
  toConsult: () => void;
}

export function createReviewWiring(w: ReviewWiring): ReviewHost {
  /** 「PR を見る」に渡す、いまの相談。指摘を渡せる選択肢が無ければ、optionNumber は無い */
  const consultFor = (t: Ticket): ReviewConsult | undefined => {
    const d = w.detailOf(t);
    if (!d || !w.waiting(t)) return undefined;
    const reason = w.consult.reasonOf(t);
    const group = askGroupOf(reason);
    const target = replyTarget(
      {
        id: t.id,
        tickets: [t],
        group,
        closed: closedPrOf(reason, d) !== undefined,
        why: '',
        deferred: false,
      },
      w.consult,
    );
    return target
      ? {
          target,
          optionNumber: fixOption(d.parsed.options, reason)?.number,
          isMerge: group === 'merge',
        }
      : undefined;
  };
  return createReviewHost({
    detailRoot: w.detailRoot,
    listRoot: w.listRoot,
    tickets: w.tickets,
    selected: w.selected,
    consultFor,
    flow: w.flow,
    conversation: w.conversation,
    store: localStorage,
    getTicket: (id) => window.twin.getTicket(id),
    load: (id) => window.twin.ticketDiff(id),
    openGitHub: (url) => void window.twin.openGitHub(url),
    createView: createReviewView,
    onScreen,
    changed: w.changed,
    toConsult: w.toConsult,
  });
}
