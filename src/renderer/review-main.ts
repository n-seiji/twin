import type { DiffFile, ReviewGroup, TicketDiff } from '../shared/ticket-diff';
import { escapeHiddenChars } from '../shared/printable';
import { clear, el } from './dom';
import { diffBoxes, type DiffBoxes, type DiffDeps } from './review-diff';
import { foot, type FootHandlers } from './review-foot';
import { groupSummary } from './review-labels';
import { ERROR_TEXT } from './review-load';
import type { ReviewPosition } from './review-state';

/** 「PR を見る」画面の本体（右）。読み込み中・失敗の文か、いまのまとまりの要約、ファイルの差分、足もと */

const LOADING_TEXT = '差分を読み込んでいます…';

export interface MainState {
  diff: TicketDiff | undefined;
  /** 読めなかった理由（読めたら undefined） */
  failure: string | undefined;
  pos: ReviewPosition;
  isMerge: boolean;
  /** PR の URL（まだ PR が無ければ undefined） */
  prUrl: string | undefined;
}

/** 描いて、差分の枠（作り直すときに dispose する）を返す。差分を出さないときは undefined */
export function drawMain(
  main: HTMLElement,
  s: MainState,
  deps: DiffDeps,
  on: FootHandlers,
): (DiffBoxes & Pick<ReturnType<typeof foot>, 'refreshFoot'>) | undefined {
  const { diff } = s;
  if (s.failure !== undefined || !diff) {
    clear(
      main,
      el(
        'p',
        { class: s.failure ? 'rv-error' : 'rv-note', role: 'status' },
        s.failure ?? LOADING_TEXT,
      ),
    );
    return undefined;
  }
  const groups: ReviewGroup[] = diff.groups;
  const g = groups[s.pos.current];
  if (!g) {
    clear(main, el('p', { class: 'rv-note' }, ERROR_TEXT.no_changes));
    return undefined;
  }
  const files: DiffFile[] = diff.files.filter((f) => g.files.includes(f.path));
  const boxes = diffBoxes(files, deps);
  const footer = foot(
    {
      diff,
      groups,
      pos: s.pos,
      isMerge: s.isMerge,
      prUrl: s.prUrl,
    },
    on,
  );
  const summary = groupSummary(groups, s.pos.current);
  clear(
    main,
    el(
      'p',
      { class: 'rv-summary' },
      summary.label
        ? el('span', { class: 'rv-sumlabel' }, summary.label)
        : null,
      escapeHiddenChars(summary.text),
    ),
    ...boxes.nodes,
    footer.root,
  );
  return { ...boxes, refreshFoot: footer.refreshFoot };
}
