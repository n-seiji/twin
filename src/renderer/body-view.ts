import type { PullRequest } from '../shared/types';
import { agoLabel } from './board';
import { el } from './dom';
import { parseCommentBody, type Span } from './run-view';

/** コメントや PR の説明の表示。値は必ず textContent で入れる */

const span = (s: Span): Node =>
  s.kind === 'bold'
    ? el('strong', {}, s.text)
    : s.kind === 'code'
      ? el('code', {}, s.text)
      : document.createTextNode(s.text);

export function commentBody(text: string): HTMLElement {
  return el(
    'div',
    { class: 'body' },
    ...parseCommentBody(text).map((blocks) =>
      el(
        'div',
        { class: 'para' },
        ...blocks.map((b) =>
          b.kind === 'heading'
            ? el('div', { class: 'c-heading' }, ...b.spans.map(span))
            : b.kind === 'item'
              ? el(
                  'div',
                  { class: 'c-item' },
                  el('span', { class: 'c-marker' }, b.marker ?? '•'),
                  el('span', {}, ...b.spans.map(span)),
                )
              : el('p', {}, ...b.spans.map(span)),
        ),
      ),
    ),
  );
}

const PR_STATE: Record<PullRequest['state'], string> = {
  draft: '下書き',
  open: 'レビュー待ち',
  merged: 'マージ済み',
  closed: 'クローズ',
};

const PR_CHECKS: Record<PullRequest['checks'], string> = {
  passing: 'CI 通過',
  failing: 'CI 失敗',
  pending: 'CI 実行中',
  none: '',
};

function pullRequestCard(pr: PullRequest): HTMLElement {
  return el(
    'li',
    { class: 'pr' },
    el('div', { class: 'pr-repo muted' }, pr.repo),
    el(
      'div',
      { class: 'pr-title' },
      el(
        'a',
        {
          href: '#',
          onclick: (e: Event) => {
            e.preventDefault();
            void window.twin.openGitHub(pr.url);
          },
        },
        `#${pr.number} ${pr.title}`,
      ),
    ),
    el(
      'div',
      { class: 'pr-meta' },
      el(
        'span',
        { class: `badge pr-state pr-${pr.state}` },
        PR_STATE[pr.state],
      ),
      PR_CHECKS[pr.checks]
        ? el(
            'span',
            { class: `badge pr-checks checks-${pr.checks}` },
            PR_CHECKS[pr.checks],
          )
        : null,
      el(
        'span',
        { class: 'muted' },
        `+${pr.additions} −${pr.deletions} ・ ${pr.changedFiles} ファイル ・ ${agoLabel(pr.updatedAt)}`,
      ),
    ),
    el(
      'details',
      { class: 'pr-body' },
      el('summary', {}, '説明を読む'),
      pr.body.trim()
        ? commentBody(pr.body)
        : el('p', { class: 'muted' }, '説明はありません'),
    ),
  );
}

/** チケットに紐づく PR。PR が無く、読めなかった repo も無ければ出さない */
export function pullRequestSection(
  pullRequests: PullRequest[],
  errors: string[],
): HTMLElement | null {
  if (!pullRequests.length && !errors.length) return null;
  return el(
    'section',
    { class: 'prs' },
    pullRequests.length ? el('h3', {}, 'プルリクエスト') : null,
    pullRequests.length
      ? el('ul', { class: 'pr-list' }, ...pullRequests.map(pullRequestCard))
      : null,
    ...errors.map((e) =>
      el('p', { class: 'muted' }, `PR を読めませんでした: ${e}`),
    ),
  );
}
