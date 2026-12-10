import {
  QUADRANT_LABEL,
  flipPriority,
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
 * 記録しているあいだは 2 つとも押せない（続けて押して、前の変更を戻さないように）。
 * 記録できたら、返ってきた値で自分の状態を更新して onSaved に渡す（一覧は読み直さず、呼び出し側が持つ一覧に当てる）。
 * 失敗は、押せるようにして、横に短く出す
 */
export function priorityToggles(
  t: Pick<Ticket, 'id' | 'priority'>,
  onSaved: (priority: TicketPriority) => void,
): HTMLElement {
  let current = {
    urgent: t.priority?.urgent ?? false,
    important: t.priority?.important ?? false,
  };
  const buttons: Record<'urgent' | 'important', HTMLButtonElement> = {
    urgent: el('button', { type: 'button', class: 'prio-toggle' }, '急ぎ'),
    important: el('button', { type: 'button', class: 'prio-toggle' }, '大事'),
  };
  const error = el('span', { class: 'prio-error', role: 'alert' });
  const show = (saving: boolean) => {
    for (const key of ['urgent', 'important'] as const) {
      buttons[key].setAttribute('aria-pressed', String(current[key]));
      buttons[key].disabled = saving;
    }
  };
  const press = (key: 'urgent' | 'important') => {
    error.textContent = '';
    show(true);
    window.twin.setTicketPriority(t.id, flipPriority(current, key)).then(
      (saved) => {
        current = { urgent: saved.urgent, important: saved.important };
        show(false);
        onSaved(saved);
      },
      (e: unknown) => {
        show(false);
        error.textContent = `記録できませんでした: ${errorText(e)}`;
      },
    );
  };
  for (const key of ['urgent', 'important'] as const)
    buttons[key].addEventListener('click', () => press(key));
  show(false);
  return el(
    'span',
    { class: 'prio-toggles', role: 'group', 'aria-label': '優先度' },
    buttons.urgent,
    buttons.important,
    error,
  );
}

/** チケットの面の 1 行: 切り替えと、だれがなぜそう付けたか */
export function priorityLine(
  t: Ticket,
  onSaved: (priority: TicketPriority) => void,
): HTMLElement {
  const note = el(
    'span',
    { class: 'prio-note muted' },
    priorityNote(t.priority),
  );
  return el(
    'div',
    { class: 'prio-line' },
    priorityToggles(t, (saved) => {
      note.textContent = priorityNote(saved);
      onSaved(saved);
    }),
    note,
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
  onSaved: (priority: TicketPriority) => void,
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
  onSaved: (id: string, priority: TicketPriority) => void;
}): HTMLElement {
  const { tickets, selected, select, onSaved } = args;
  const open = tickets.filter((t) => t.state === 'open' && t.stage !== 'done');
  const groups = groupByQuadrant(open);
  const list = (items: Ticket[]) =>
    items.length
      ? el(
          'ul',
          { class: 'prio-list' },
          ...items.map((t) =>
            ticketRow(t, selected, select, (p) => onSaved(t.id, p)),
          ),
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
