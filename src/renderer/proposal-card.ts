import {
  commitTargetLine,
  proposalTitle,
  routeConsequences,
  routeRows,
  type ChatProposal,
  type RouteCell,
} from '../shared/route-change';
import { STAGE_LABEL } from '../shared/types';
import { el } from './dom';
import { isOpenableUrl } from './escalation-view';

/**
 * 「分身に聞く」の、手順の変更のカード。core が検証して保存した値（repo、種類、いまの手順、新しい手順）だけから描く。
 * モデルの文は使わない。起きることの文も、手順の前後から本体が計算したもの（shared/route-change.ts）。
 * 押せるのは、待っているカード（pending）のボタンだけ。適用済み・やめた・失敗したカードにボタンは無い
 */

const row = (label: string, cells: RouteCell[]): HTMLElement =>
  el(
    'div',
    { class: 'proposal-row' },
    el('span', { class: 'proposal-row-label' }, label),
    el(
      'ol',
      { class: 'proposal-stages' },
      ...cells.map((c) =>
        el(
          'li',
          {
            class: `proposal-stage ${c.mark}`,
            title:
              c.mark === 'removed'
                ? '外れます'
                : c.mark === 'added'
                  ? '増えます'
                  : '',
          },
          c.mark === 'added'
            ? `＋${STAGE_LABEL[c.stage]}`
            : STAGE_LABEL[c.stage],
        ),
      ),
    ),
  );

export function proposalCard(
  p: ChatProposal,
  actions: { apply: () => void; cancel: () => void; busy: boolean },
): HTMLElement {
  const rows = routeRows(p.before, p.after);
  const status = ((): HTMLElement => {
    if (p.status === 'pending')
      return el(
        'div',
        { class: 'proposal-actions' },
        el(
          'button',
          {
            type: 'button',
            class: 'proposal-apply',
            disabled: actions.busy,
            onclick: actions.apply,
          },
          actions.busy ? '書き込んでいます…' : 'この手順に変える',
        ),
        el(
          'button',
          {
            type: 'button',
            class: 'secondary',
            disabled: actions.busy,
            onclick: actions.cancel,
          },
          'やめる',
        ),
      );
    if (p.status === 'applied')
      return el(
        'p',
        { class: 'proposal-status ok' },
        '手順を変えました。',
        p.note
          ? el('span', { class: 'proposal-note-text' }, ` ${p.note} `)
          : null,
        p.commitUrl && isOpenableUrl(p.commitUrl)
          ? el(
              'a',
              {
                href: '#',
                onclick: (e: Event) => {
                  e.preventDefault();
                  void window.twin.openGitHub(p.commitUrl as string);
                },
              },
              'コミットを開く',
            )
          : null,
      );
    if (p.status === 'cancelled')
      return el(
        'p',
        { class: 'proposal-status' },
        'やめました。変えていません。',
      );
    return el(
      'p',
      { class: 'proposal-status fail', role: 'alert' },
      `変えられませんでした: ${p.reason ?? '理由は分かりません'}`,
    );
  })();
  return el(
    'section',
    { class: `proposal ${p.status}`, 'aria-label': '手順の変更の提案' },
    el('h4', { class: 'proposal-title' }, proposalTitle(p)),
    row('今', rows.before),
    row('新しい', rows.after),
    el(
      'ul',
      { class: 'proposal-effects' },
      ...routeConsequences(p.before, p.after, p.autonomy).map((t) =>
        el('li', {}, t),
      ),
    ),
    p.status === 'pending'
      ? el(
          'p',
          { class: 'muted proposal-note' },
          `${commitTargetLine(p)}。次に動かすチケットから効きます`,
        )
      : null,
    status,
  );
}
