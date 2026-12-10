import {
  QUADRANT_LABEL,
  groupByQuadrant,
  type Quadrant,
  type TicketPriority,
} from '../shared/priority';
import { errorText, el } from './dom';
import { repoName } from './home';
import { kindMark } from './kind-mark';
import type { Ticket } from '../shared/types';

/** 優先度（急ぎ × 大事）の描画。ダイヤの左に出す 4 象限の一覧と、チケットの面の 1 行。値は必ず textContent で入れる */

const WHO: Record<TicketPriority['by'], string> = {
  twin: '分身の判断',
  owner: 'あなたが設定',
};

/** 1 行の説明（だれが付けたか、理由）。付いていなければ、分身が振り分けるまで空の旨 */
export function priorityNote(p: TicketPriority | undefined): string {
  if (!p) return '振り分けのあとに付きます。ここで付けることもできます';
  return p.reason ? `${WHO[p.by]}: ${p.reason}` : WHO[p.by];
}

/**
 * 急ぎ・大事の切り替え 2 つ。押すと、もう一方はそのままで、押した方だけ反転して記録する。
 * 記録できたら onSaved（画面の読み直し）。失敗は、押したボタンの横ではなく alert で見せる
 */
export function priorityToggles(
  t: Pick<Ticket, 'id' | 'priority'>,
  onSaved: () => void,
): HTMLElement {
  const current = { urgent: false, important: false, ...t.priority };
  const make = (key: 'urgent' | 'important', label: string) => {
    const button = el(
      'button',
      {
        type: 'button',
        class: 'prio-toggle',
        'aria-pressed': String(current[key]),
        onclick: () => {
          const next = { ...current, [key]: !current[key] };
          button.disabled = true;
          window.twin
            .setTicketPriority(t.id, {
              urgent: next.urgent,
              important: next.important,
            })
            .then(onSaved, (e: unknown) => {
              button.disabled = false;
              window.alert(errorText(e));
            });
        },
      },
      label,
    );
    return button;
  };
  return el(
    'span',
    { class: 'prio-toggles', role: 'group', 'aria-label': '優先度' },
    make('urgent', '急ぎ'),
    make('important', '大事'),
  );
}

/** チケットの面の 1 行: 切り替えと、だれがなぜそう付けたか */
export function priorityLine(t: Ticket, onSaved: () => void): HTMLElement {
  return el(
    'div',
    { class: 'prio-line' },
    priorityToggles(t, onSaved),
    el('span', { class: 'prio-note muted' }, priorityNote(t.priority)),
  );
}

const CELLS: { id: Quadrant | 'unset'; title: string; hint: string }[] = [
  { id: 'both', title: QUADRANT_LABEL.both, hint: 'いちばん先に' },
  { id: 'important', title: QUADRANT_LABEL.important, hint: '急ぎではない' },
  { id: 'urgent', title: QUADRANT_LABEL.urgent, hint: '大事ではない' },
  { id: 'neither', title: QUADRANT_LABEL.neither, hint: '後回しでよい' },
];

function ticketRow(
  t: Ticket,
  selected: string | undefined,
  select: (id: string) => void,
  onSaved: () => void,
): HTMLElement {
  return el(
    'li',
    { class: 'prio-item' },
    el(
      'button',
      {
        type: 'button',
        class: `prio-open${t.id === selected ? ' sel' : ''}`,
        'aria-pressed': String(t.id === selected),
        onclick: () => select(t.id),
      },
      kindMark(t.kind),
      el('span', { class: 'prio-id' }, `${repoName(t.repo)}#${t.number}`),
      el('span', { class: 'prio-title', title: t.title }, t.title),
    ),
    priorityToggles(t, onSaved),
    t.priority
      ? el('span', { class: 'prio-note muted' }, priorityNote(t.priority))
      : null,
  );
}

/** ダイヤの左に出す 4 象限。終わったチケットは出さない。付いていないものは、下の「未設定」にまとめる */
export function priorityMap(args: {
  tickets: Ticket[];
  selected: string | undefined;
  select: (id: string) => void;
  onSaved: () => void;
}): HTMLElement {
  const { tickets, selected, select, onSaved } = args;
  const open = tickets.filter((t) => t.state === 'open' && t.stage !== 'done');
  const groups = groupByQuadrant(open);
  const list = (items: Ticket[]) =>
    items.length
      ? el(
          'ul',
          { class: 'prio-list' },
          ...items.map((t) => ticketRow(t, selected, select, onSaved)),
        )
      : el('p', { class: 'prio-empty muted' }, 'ありません');
  return el(
    'div',
    { class: 'prio' },
    el(
      'div',
      { class: 'prio-grid' },
      ...CELLS.map((c) =>
        el(
          'section',
          { class: `prio-cell prio-${c.id}`, 'aria-label': c.title },
          el(
            'h3',
            {},
            c.title,
            el('span', { class: 'prio-count' }, String(groups[c.id].length)),
          ),
          el('p', { class: 'prio-hint muted' }, c.hint),
          list(groups[c.id]),
        ),
      ),
    ),
    groups.unset.length
      ? el(
          'section',
          { class: 'prio-cell prio-unset', 'aria-label': '未設定' },
          el(
            'h3',
            {},
            '未設定',
            el('span', { class: 'prio-count' }, String(groups.unset.length)),
          ),
          el(
            'p',
            { class: 'prio-hint muted' },
            '振り分けの前か、この機能より前のチケットです',
          ),
          list(groups.unset),
        )
      : null,
  );
}
