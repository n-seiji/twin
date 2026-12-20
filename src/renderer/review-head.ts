import type { PullRequest, Ticket } from '../shared/types';
import type { TicketDiff } from '../shared/ticket-diff';
import { escapeHiddenChars } from '../shared/printable';
import { clear, el } from './dom';
import { repoName } from './home';
import { countText, totals } from './review-omitted';

/** 「PR を見る」画面の見出し（固定）。PR の題、リポジトリ名などは GitHub と分身が書いた文字列なので、隠す・並べ替える文字を見える形にして出す */

export const UPDATED_TEXT = {
  head: '前に見たときから、変更が更新されています。見た印は付け直しです',
  groups:
    '分身のレビューで、変更のまとまりの分け方が更新されました。見た印は付け直しです',
} as const;
export const UNCHANGED_TEXT = '変更は読み込んだときのままです';
const TRUNCATED_TEXT = '差分が大きいため、一部のファイルや行を省いています';

export interface HeadState {
  ticket: Ticket;
  pr: PullRequest | undefined;
  diff: TicketDiff | undefined;
  loading: boolean;
  updated: 'head' | 'groups' | undefined;
  checked: string | undefined;
}

/** 見出しの右の、リポジトリ、+足した −消した、ファイル数、先頭のコミット。省いた分があれば、どの数も「以上」 */
export function metaText(s: HeadState): string {
  const { ticket, diff } = s;
  const t = diff ? totals(diff) : undefined;
  return [
    escapeHiddenChars(ticket.repo),
    t
      ? `+${countText(t.added, '', t.atLeast)} −${countText(t.removed, '', t.atLeast)}`
      : '',
    t ? countText(t.files, ' ファイル', t.atLeast) : '',
    diff ? diff.head.slice(0, 7) : '',
  ]
    .filter(Boolean)
    .join(' ・ ');
}

/** 見出しの題。PR の題とチケットの題は GitHub の文字列なので、隠す文字を見える形にする（区切りの全角の空白は、こちらが置いたもの） */
export const titleText = (
  ticket: Pick<Ticket, 'title'>,
  pr: Pick<PullRequest, 'number' | 'title'> | undefined,
): string =>
  pr
    ? `PR #${pr.number}　${escapeHiddenChars(pr.title)}`
    : `変更　${escapeHiddenChars(ticket.title)}`;

export function drawHead(
  head: HTMLElement,
  s: HeadState,
  on: { back(): void; reload(): void },
): void {
  const { ticket, pr } = s;
  const label = escapeHiddenChars(`${repoName(ticket.repo)}#${ticket.number}`);
  clear(
    head,
    el(
      'div',
      { class: 'rv-head-row' },
      el(
        'button',
        { type: 'button', class: 'link back', onclick: on.back },
        `← ${label} に戻る`,
      ),
      el('h1', { class: 'rv-title' }, titleText(ticket, pr)),
      el('span', { class: 'rv-meta' }, metaText(s)),
      el(
        'button',
        {
          type: 'button',
          class: 'secondary small',
          disabled: s.loading,
          onclick: on.reload,
        },
        '読み直す',
      ),
    ),
    s.updated
      ? el('p', { class: 'rv-note', role: 'status' }, UPDATED_TEXT[s.updated])
      : null,
    s.checked ? el('p', { class: 'rv-note', role: 'status' }, s.checked) : null,
    s.diff?.truncated ? el('p', { class: 'rv-note' }, TRUNCATED_TEXT) : null,
  );
}
