import {
  DEFAULT_KINDS,
  reportsOnly,
  type KindDef,
} from '../shared/definitions';
import type { PullRequest, Ticket } from '../shared/types';
import { el, preventEnterRepeat } from './dom';
import { STAGES } from './home';

export type ReviewPreview = { ticket: Ticket; pullRequests: PullRequest[] };

export function prToReview(repo: string, prs: readonly PullRequest[]) {
  const own = prs.filter((pr) => pr.repo === repo);
  const candidates = own.length ? own : prs;
  return (
    candidates.find((p) => p.state === 'open' || p.state === 'draft') ??
    candidates[0]
  );
}

const order = (s: Ticket['stage']): number =>
  STAGES.findIndex((x) => x.id === s);

/**
 * 「PR を見る」を出すか（レビューの段階と、相談の PR の並びで使う）。
 * 開いている PR があればその番号。PR がまだ無いときは、レビューまで進んだ作業ブランチ（変更があるはずのもの）に「変更を見る」。
 * 変更が本当にあるかは、開いたときに ticketDiff が言う（チケットの詳細には、ブランチの変更の有無が無い）
 */
export function reviewEntryLabel(
  t: Ticket,
  prs: readonly PullRequest[],
  kinds: readonly KindDef[] = DEFAULT_KINDS,
): string | undefined {
  const live = prToReview(t.repo, prs);
  if (live?.state === 'open' || live?.state === 'draft')
    return `PR #${live.number} を見る`;
  if (prs.length) return undefined;
  const reached =
    t.state === 'open' &&
    !reportsOnly(kinds, t.kind) &&
    t.route.includes('review') &&
    t.stage !== 'done' &&
    order(t.stage) >= order('review');
  return reached ? '変更を見る' : undefined;
}

/**
 * 記録は追記のたびに作り直すので、フォーカスを戻すためのキーを付ける。
 * 見る対象が変わったら別のキーにする（Enter で、思っていたものと違う PR を開かないため）
 */
export const reviewEntryButton = (
  ticketId: string,
  label: string,
  open: () => void,
): HTMLElement =>
  el(
    'button',
    {
      type: 'button',
      class: 'secondary small',
      'data-key': `review:${ticketId}:${label}`,
      onkeydown: preventEnterRepeat,
      onclick: open,
    },
    label,
  );
