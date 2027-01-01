import type { ReviewGroup, TicketDiff } from '../shared/ticket-diff';
import { escapeHiddenChars } from '../shared/printable';
import { clear, el } from './dom';
import { groupTitle } from './review-labels';
import { allSeenText, omitted } from './review-omitted';
import { step, type ReviewPosition } from './review-state';

/** いまのまとまりの下。「見た」、「次」、全部見たときの 1 行（出せなかった分があれば、「全部」とは言わない） */

const ALL_SEEN_TEXT =
  '全部のまとまりを見ました。承認の操作はありません（自分の PR は GitHub の決まりで承認できないためです）。';
const MERGE_PENDING_TEXT = 'マージは、分身が出したマージの確認で決めます。';
const MERGE_LATER_TEXT =
  'マージは、分身がマージの確認を出したときに、そこで決めます。';
const FULL_DIFF_LINK = 'GitHub で全体を開く';

export interface FootState {
  diff: TicketDiff;
  groups: readonly ReviewGroup[];
  pos: ReviewPosition;
  isMerge: boolean;
  /** PR の URL（まだ PR が無ければ undefined） */
  prUrl: string | undefined;
}

export interface FootHandlers {
  mark(): void;
  go(next: ReviewPosition): void;
  toConsult(): void;
  openGitHub(url: string): void;
}

export function foot(s: FootState, on: FootHandlers) {
  const { groups, pos } = s;
  const seenNow = pos.seen.has(pos.current);
  const all = pos.seen.size === groups.length;
  const note = el('span', { class: 'rv-note' });
  let shown: Pick<FootState, 'isMerge' | 'prUrl'> | undefined;
  const refreshFoot = (isMerge: boolean, prUrl: string | undefined) => {
    if (!all || (shown?.isMerge === isMerge && shown.prUrl === prUrl)) return;
    shown = { isMerge, prUrl };
    const text = allSeenText(
      omitted(s.diff),
      ALL_SEEN_TEXT,
      prUrl !== undefined,
    );
    clear(
      note,
      text,
      isMerge ? MERGE_PENDING_TEXT : MERGE_LATER_TEXT,
      prUrl !== undefined && text !== ALL_SEEN_TEXT
        ? el(
            'a',
            {
              href: '#',
              onclick: (e: Event) => {
                e.preventDefault();
                on.openGitHub(prUrl);
              },
            },
            FULL_DIFF_LINK,
          )
        : null,
      isMerge
        ? el(
            'button',
            { type: 'button', class: 'link', onclick: on.toConsult },
            'マージの確認へ',
          )
        : null,
    );
  };
  refreshFoot(s.isMerge, s.prUrl);
  const root = el(
    'div',
    { class: 'rv-foot' },
    el(
      'button',
      {
        type: 'button',
        class: `rv-seenb${seenNow ? ' on' : ''}`,
        'aria-pressed': String(seenNow),
        onclick: on.mark,
      },
      el('i', { 'aria-hidden': 'true' }),
      '見た',
    ),
    all
      ? note
      : pos.current < groups.length - 1
        ? el(
            'button',
            {
              type: 'button',
              class: 'secondary small',
              onclick: () => on.go(step(pos, groups.length)),
            },
            `次: ${escapeHiddenChars(groupTitle(groups, pos.current + 1))} →`,
          )
        : null,
  );
  return { root, refreshFoot };
}
