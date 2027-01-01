import type { PullRequest } from '../shared/types';
import { agoLabel } from './home';
import { el, rememberedDetails, type OpenState } from './dom';
import { parseCommentBody, type Span } from './run-view';

/** コメントや PR の説明の表示。値は必ず textContent で入れる */

/** 文字を Node にする。既定は textNode 1 つ。チャットは、この中でチケットの参照をボタンにする */
export type TextNodes = (text: string) => Node[];

const plainText: TextNodes = (t) => [document.createTextNode(t)];

export function commentBody(
  text: string,
  nodes: TextNodes = plainText,
): HTMLElement {
  // コードの中は、参照があっても文字のまま
  const span = (s: Span): Node[] =>
    s.kind === 'bold'
      ? [el('strong', {}, ...nodes(s.text))]
      : s.kind === 'code'
        ? [el('code', {}, s.text)]
        : nodes(s.text);
  return el(
    'div',
    { class: 'body' },
    ...parseCommentBody(text).map((blocks) =>
      el(
        'div',
        { class: 'para' },
        ...blocks.map((b) =>
          b.kind === 'heading'
            ? el('div', { class: 'c-heading' }, ...b.spans.flatMap(span))
            : b.kind === 'item'
              ? el(
                  'div',
                  { class: 'c-item' },
                  el('span', { class: 'c-marker' }, b.marker ?? '•'),
                  el('span', {}, ...b.spans.flatMap(span)),
                )
              : el('p', {}, ...b.spans.flatMap(span)),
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

// カードを作り直しても、開いた説明が、読んでいる途中で閉じないように覚える
const bodyOpen: OpenState = new Map();

export function refreshPullRequestTimes(card: HTMLElement): void {
  for (const time of card.querySelectorAll<HTMLTimeElement>('.pr-meta time')) {
    const text = time.firstChild;
    const label = agoLabel(time.dateTime);
    if (text && text.textContent !== label) text.textContent = label;
  }
}

/** 説明は畳んで出す。相談の中で開いておくと、確定のボタンが何画面も下に下がる */
export function pullRequestCard(pr: PullRequest): HTMLElement {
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
        `+${pr.additions} −${pr.deletions} ・ ${pr.changedFiles} ファイル ・ `,
        el('time', { datetime: pr.updatedAt }, agoLabel(pr.updatedAt)),
      ),
    ),
    rememberedDetails(
      bodyOpen,
      pr.url,
      false,
      { class: 'pr-body' },
      el('summary', { 'data-focus': 'pr:' + pr.url }, '説明を読む'),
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
