import { clear, el, errorText } from './dom';
import { UNQUEUE_LABEL, STOP_LABEL } from './run-state';
import type { ListGroup, ListRow, RunAction } from './ticket-list';
import { TIDY_ACTIONS, canTidy, type TidyAction } from './ticket-tidy';

/** チケットの一覧（全チケットを、状態ごとの組に分けた行）の描画。値は必ず textContent で入れる。行の操作は、行の右の小さなメニューに置く */

const RUN_LABEL: Record<RunAction, string> = {
  start: '始める',
  resume: '続きを進める',
  stop: STOP_LABEL,
  unqueue: UNQUEUE_LABEL,
};

export interface ListViewDeps {
  /** 行を押す、またはメニューの「開く」。チケットの面を右に出す */
  select: (id: string) => void;
  /** 実行を始める、続ける */
  start: (id: string) => void;
  /** 実行を止める、順番から外す */
  stop: (id: string) => void;
  /** 片付けたあと、読み直す */
  refresh: () => void;
  /** 動いているチケットの、いま何をしているかの 1 行 */
  liveLine: (id: string) => string;
}

export interface ListViewArgs {
  groups: ListGroup[];
  selected: string | undefined;
}

export interface TicketListView {
  root: HTMLElement;
  render: (args: ListViewArgs) => void;
  /** 「あなたの番」だけに絞る、すべてに戻す（ホームの上の帯から開くときに使う） */
  filterOwner: (on: boolean) => void;
}

export function createTicketListView(deps: ListViewDeps): TicketListView {
  const root = el('div', { class: 'tl' });
  let last: ListViewArgs = { groups: [], selected: undefined };
  let ownerOnly = false;
  /** 操作のメニューを開いている行（読み直しで描き直しても開いたままにする） */
  let menuFor: string | undefined;

  const redraw = () => render(last);
  const closeMenu = (refocus = true) => {
    const id = menuFor;
    menuFor = undefined;
    redraw();
    // 描き直しでボタンごと作り直すので、フォーカスは開いた行の「…」へ戻す（body に落とさない）
    if (id && refocus)
      root
        .querySelector<HTMLElement>(
          `[data-focus="${CSS.escape(`menu:${id}`)}"]`,
        )
        ?.focus();
  };
  document.addEventListener('click', (e) => {
    if (menuFor && !(e.target as Element).closest('.tl-menu, .tl-menu-btn'))
      closeMenu(false);
  });
  document.addEventListener('keydown', (e) => {
    if (menuFor && e.key === 'Escape') closeMenu();
  });

  const tidyItem = (row: ListRow, action: TidyAction) => {
    const button = el(
      'button',
      {
        type: 'button',
        class: 'tl-menu-item',
        role: 'menuitem',
        onclick: () => {
          closeMenu();
          if (!window.confirm(action.confirm)) return;
          action.run(row.ticket.id).then(deps.refresh, (e: unknown) => {
            window.alert(errorText(e));
          });
        },
      },
      action.label,
    );
    return button;
  };

  const menu = (row: ListRow): HTMLElement => {
    const t = row.ticket;
    const active = row.state === 'running' || row.state === 'queued';
    const item = (label: string, act: () => void) =>
      el(
        'button',
        {
          type: 'button',
          class: 'tl-menu-item',
          role: 'menuitem',
          onclick: () => {
            closeMenu();
            act();
          },
        },
        label,
      );
    return el(
      'div',
      { class: 'tl-menu', role: 'menu' },
      item('開く', () => deps.select(t.id)),
      row.run
        ? item(RUN_LABEL[row.run], () =>
            row.run === 'stop' || row.run === 'unqueue'
              ? deps.stop(t.id)
              : deps.start(t.id),
          )
        : null,
      canTidy(t, active) ? el('hr', {}) : null,
      ...(canTidy(t, active) ? TIDY_ACTIONS.map((a) => tidyItem(row, a)) : []),
    );
  };

  const rowView = (row: ListRow): HTMLElement => {
    const t = row.ticket;
    const selected = t.id === last.selected;
    const open = menuFor === t.id;
    return el(
      'div',
      { class: `tl-item${row.state === 'finished' ? ' fin' : ''}` },
      el(
        'button',
        {
          type: 'button',
          class: `tl-row${selected ? ' sel' : ''}`,
          'aria-pressed': String(selected),
          'data-focus': `row:${t.id}`,
          onclick: () => deps.select(t.id),
        },
        el('span', { class: 'tl-id', title: t.id }, row.label),
        el(
          'span',
          { class: 'tl-main' },
          el('span', { class: 'tl-name', title: t.title }, t.title),
          el(
            'span',
            { class: 'tl-line' },
            row.state === 'running'
              ? el(
                  'span',
                  { class: 'live-line', 'data-ticket': t.id },
                  deps.liveLine(t.id),
                )
              : row.line,
          ),
        ),
      ),
      el(
        'button',
        {
          type: 'button',
          class: 'tl-menu-btn',
          'aria-label': `${row.label} の操作`,
          'aria-haspopup': 'menu',
          'aria-expanded': String(open),
          'data-focus': `menu:${t.id}`,
          onclick: () => {
            menuFor = open ? undefined : t.id;
            redraw();
          },
        },
        '…',
      ),
      open ? menu(row) : null,
    );
  };

  const filterButton = (id: 'all' | 'owner', label: string) =>
    el(
      'button',
      {
        type: 'button',
        class: 'tl-filter-btn',
        'aria-pressed': String(ownerOnly === (id === 'owner')),
        'data-focus': `filter:${id}`,
        onclick: () => {
          ownerOnly = id === 'owner';
          redraw();
        },
      },
      label,
    );

  function render(args: ListViewArgs): void {
    last = args;
    // ボタンごと作り直すので、キーボードで押したあとのフォーカスは同じボタンに戻す。
    // マウスで押したあとは戻さない（プログラムからの focus() で、キーボード用の輪が出てしまう）
    const focused =
      root.querySelector<HTMLElement>(':focus-visible')?.dataset.focus;
    const groups = ownerOnly
      ? args.groups.filter((g) => g.id === 'owner')
      : args.groups;
    clear(
      root,
      el(
        'div',
        { class: 'tl-filter', role: 'group', 'aria-label': '絞り込み' },
        filterButton('all', 'すべて'),
        filterButton('owner', 'あなたの番'),
      ),
      ...groups.flatMap((g) => [
        el(
          'h3',
          { class: `tl-group ${g.id}` },
          g.title,
          el('span', { class: 'tl-count' }, String(g.rows.length)),
        ),
        ...g.rows.map(rowView),
      ]),
      ownerOnly && !groups.length
        ? el(
            'p',
            { class: 'muted tl-empty' },
            'あなたの番のチケットはありません',
          )
        : null,
    );
    if (focused)
      root
        .querySelector<HTMLElement>(`[data-focus="${CSS.escape(focused)}"]`)
        ?.focus();
    openMenuUp();
  }

  /** 開いたメニューが、一覧のスクロール枠の下端（無ければ窓の下端）からはみ出すなら、上向きに開く */
  function openMenuUp(): void {
    const m = root.querySelector<HTMLElement>('.tl-menu');
    if (!m) return;
    const box = (root.closest('.tickets-list') ?? root).getBoundingClientRect();
    const bottom = Math.min(box.bottom, window.innerHeight);
    m.classList.toggle('up', m.getBoundingClientRect().bottom > bottom);
  }

  return {
    root,
    render,
    filterOwner: (on) => {
      ownerOnly = on;
      redraw();
    },
  };
}
