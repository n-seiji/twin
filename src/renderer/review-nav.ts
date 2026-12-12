import type { DiffFile, ReviewGroup } from '../shared/ticket-diff';
import { escapeHiddenChars } from '../shared/printable';
import { clear, el } from './dom';
import { groupTitle } from './review-labels';
import { groupStats, type ReviewPosition } from './review-state';

/** 「PR を見る」画面の、まとまりの一覧（見た印、名前、+/−） */

export function drawNav(
  nav: HTMLElement,
  s: {
    groups: readonly ReviewGroup[];
    files: readonly DiffFile[];
    pos: ReviewPosition;
  },
  goto: (i: number) => void,
): void {
  const { groups, files, pos } = s;
  clear(
    nav,
    ...(groups.length
      ? [
          el(
            'div',
            { class: 'rv-count' },
            '見た ',
            el('b', {}, `${pos.seen.size} / ${groups.length}`),
          ),
          ...groups.map((g, i) => {
            const st = groupStats(g, files);
            return el(
              'button',
              {
                type: 'button',
                class: `rv-gi${i === pos.current ? ' cur' : ''}${pos.seen.has(i) ? ' seen' : ''}`,
                ...(i === pos.current ? { 'aria-current': 'true' } : {}),
                onclick: () => goto(i),
              },
              el('i', { 'aria-hidden': 'true' }),
              el('span', {}, escapeHiddenChars(groupTitle(groups, i))),
              el('span', { class: 'rv-gstat' }, `+${st.added} −${st.removed}`),
              pos.seen.has(i)
                ? el('span', { class: 'rv-sr' }, '（見た）')
                : null,
            );
          }),
        ]
      : []),
  );
}
