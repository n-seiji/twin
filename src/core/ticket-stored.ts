import type { TicketComment, TicketSummary } from '../shared/types';
import { DENIALS_FILE, trustedConsultation } from './grants';
import type { TwinHome } from './home';
import type { RecoverAsk } from './pull-request';
import { latestReviewGroups, type StoredReviewGroups } from './review-groups';
import { TICKET_SUMMARIES_FILE, latestTicketSummary } from './ticket-summary';

/** チケットの画面が、コアの記録（TWIN_HOME）から読む補助の値。読めなくても画面は出すので、読めなかったことは記録に残して代わりの値を返す */

type Info = (ticket: string, text: string) => void;

export function storedTicketSummary(
  home: Pick<TwinHome, 'readJsonl'>,
  id: string,
  info: Info,
): TicketSummary | undefined {
  try {
    return latestTicketSummary(
      home.readJsonl<unknown>(TICKET_SUMMARIES_FILE),
      id,
    );
  } catch (error) {
    info(id, `ticket-summaries.jsonl を読めませんでした: ${String(error)}`);
    return undefined;
  }
}

export function storedReviewGroups(
  home: Pick<TwinHome, 'readJsonl'>,
  id: string,
  info: Info,
): StoredReviewGroups {
  try {
    return latestReviewGroups(
      home.readJsonl<unknown>('state/review-groups.jsonl'),
      id,
    );
  } catch (error) {
    info(id, `review-groups.jsonl を読めませんでした: ${String(error)}`);
    return { groups: [] };
  }
}

/** いまの確認について、コアの記録から分かること（文面は読まない）。recoverOffer に渡す */
export function recoverAsk(
  home: TwinHome,
  id: string,
  comment: TicketComment | undefined,
  owner: string,
): RecoverAsk {
  const record = trustedConsultation(home, id, comment, owner);
  return {
    reason: record?.reason,
    hasPermitRecord:
      !!comment &&
      (home
        .readJsonl<{ ticket: string; commentId: number }>(DENIALS_FILE)
        .some((r) => r.ticket === id && r.commentId === comment.id) ||
        !!record?.requested?.length),
    kinds: record?.kinds,
  };
}
