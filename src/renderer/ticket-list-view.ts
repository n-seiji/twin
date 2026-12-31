import { clear, el } from './dom';
import type { Stage, Ticket } from '../shared/types';
import { UNQUEUE_LABEL, STOP_LABEL } from './run-state';
import { stationName } from './home';
import { currentKinds } from './kinds';
import { markEl, stageMarks, type Mark } from './stage-mark';
import type { ListGroup, ListRow, RunAction } from './ticket-list';
import { TIDY_ACTIONS, canTidy, type TicketActions } from './ticket-tidy';
import { tidyButton } from './tidy-button';

/** チケットの一覧（全チケットを、状態ごとの組に分けた行）の描画。値は必ず textContent で入れる。行の操作は、行の右の小さなメニューに置く */

const RUN_LABEL: Record<RunAction, string> = {
  start: '始める',
  resume: '続きを進める',
  stop: STOP_LABEL,
  unqueue: UNQUEUE_LABEL,
};

const menuItemKey = (id: string, label: string) => `menu:${id}:${label}`;

// 同じ位置が「続きを進める」から「止める」に変わることがある。片付けの間は「…」も押せないので、同じ行の段階のボタンに戻す。
const listFocusKeys = (focused: string) => {
  const [kind, id] = focused.split(':');
  return kind === 'menu' ? [focused, `menu:${id}`, `stages:${id}`] : [focused];
};

export interface ListViewDeps {
  warm: (ticket: Ticket, row: HTMLElement) => () => void;
  /** 行を押す、またはメニューの「開く」。チケットの面を右に出す */
  select: (id: string) => void;
  /** 実行を始める、続ける */
  start: (id: string) => void;
  /** 実行を止める、順番から外す */
  stop: (id: string) => void;
  actions: TicketActions;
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
  /** 段階の線を開いている行（読み直しで描き直しても開いたままにする。メモリだけで、複数開ける） */
  const opened = new Set<string>();

  // 別の窓に移ると :focus-visible が外れる。同じボタンでマウスからキーへ移ると focusin は来ない。
  let keyboardFocus = false;
  const rememberFocus = (event: Event) => {
    keyboardFocus = (event.target as HTMLElement).matches(':focus-visible');
  };
  root.addEventListener('focusin', rememberFocus);
  root.addEventListener('keydown', rememberFocus);

  const inView = (button: HTMLElement) => {
    const bounds = (
      root.closest('.tickets-list') ?? root
    ).getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    return (
      rect.top >= Math.max(0, bounds.top) &&
      rect.bottom <= Math.min(bounds.bottom, window.innerHeight)
    );
  };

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
    const panel = el(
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
      ...(canTidy(t, active)
        ? TIDY_ACTIONS.map((a) =>
            tidyButton(a, t.id, {
              class: 'tl-menu-item',
              role: 'menuitem',
              pressed: closeMenu,
              actions: deps.actions,
            }),
          )
        : []),
    );
    for (const button of panel.querySelectorAll('button'))
      button.dataset.focus = menuItemKey(t.id, button.textContent);
    return panel;
  };

  /** 段階の線。チケットの面と同じ印と段階名。いまの段階の下に、動いていれば「いま何をしているか」、そうでなければ状態の 1 行を出す */
  const trackItem = (row: ListRow, stage: Stage, mark: Mark): HTMLElement => {
    const running = row.state === 'running';
    // 完了で閉じたものは、いまの段階も「済み」の印になる。いまの段階は、済みでも中空でもない印のとき
    const current = mark !== 'passed' && mark !== 'todo';
    const line = !current
      ? null
      : running
        ? el(
            'span',
            { class: 'live-line', 'data-ticket': row.ticket.id },
            deps.liveLine(row.ticket.id),
          )
        : row.line;
    const dot = markEl(mark, stage);
    if (current && running) dot.className = 'tl-spin';
    return el(
      'li',
      {
        class: `tl-step ${mark === 'passed' ? 'done' : current ? 'current' : 'todo'}${current && running ? ' running' : ''}`,
        'aria-current': current ? 'step' : false,
      },
      el('span', { class: 'tl-dot' }, dot),
      el(
        'span',
        { class: 'tl-step-body' },
        el(
          'span',
          { class: 'tl-step-name' },
          stationName(stage, row.ticket.kind, currentKinds()),
        ),
        line ? el('span', { class: 'tl-step-line' }, line) : null,
      ),
    );
  };

  let cancelWarm: (() => void) | undefined;
  const stopWarm = () => {
    cancelWarm?.();
    cancelWarm = undefined;
  };
  const rowView = (data: ListRow): HTMLElement => {
    const t = data.ticket;
    const pending = deps.actions.pendingTidy(t.id);
    const row = pending ? { ...data, line: pending.progress } : data;
    const enter = (event: Event) => {
      stopWarm();
      cancelWarm = deps.warm(t, event.currentTarget as HTMLElement);
    };
    const selected = t.id === last.selected;
    const open = menuFor === t.id;
    const expanded = opened.has(t.id);
    const marks = stageMarks(t, row.state);
    const trackId = `tl-track-${encodeURIComponent(t.id)}`;
    // いまの段階の下に状態の 1 行を出すとき、行の方の 1 行は重なるので隠す
    const inTrack =
      marks.some((m) => m.mark !== 'passed' && m.mark !== 'todo') &&
      (row.state === 'running' || row.line !== '');
    const item = el(
      'div',
      {
        class: `tl-item${row.state === 'finished' ? ' fin' : ''}${expanded ? ' expanded' : ''}${inTrack ? ' in-track' : ''}`,
      },
      el(
        'div',
        { class: 'tl-head' },
        el(
          'button',
          {
            type: 'button',
            class: `tl-row${selected ? ' sel' : ''}`,
            'aria-pressed': String(selected),
            'data-focus': `row:${t.id}`,
            onpointerenter: enter,
            onpointerleave: stopWarm,
            onfocus: enter,
            onblur: stopWarm,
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
            class: 'tl-stages-btn',
            'aria-label': `${row.label} の段階を見る`,
            'aria-expanded': String(expanded),
            'aria-controls': trackId,
            'data-focus': `stages:${t.id}`,
            onclick: (e) => {
              // 描き直さず、いまの要素の状態だけ替える（高さの動きを見せるため）
              const on = !opened.has(t.id);
              if (on) opened.add(t.id);
              else opened.delete(t.id);
              item.classList.toggle('expanded', on);
              (e.currentTarget as HTMLElement).setAttribute(
                'aria-expanded',
                String(on),
              );
            },
          },
          el('i', { class: 'tl-chevron', 'aria-hidden': 'true' }),
        ),
        el(
          'button',
          {
            type: 'button',
            class: 'tl-menu-btn',
            disabled: !!pending,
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
      ),
      el(
        'div',
        { class: 'tl-track-wrap', id: trackId },
        el(
          'div',
          { class: 'tl-track-clip' },
          el(
            'ol',
            { class: 'tl-track', 'aria-label': `${row.label} の段階` },
            ...marks.map((m) => trackItem(row, m.stage, m.mark)),
          ),
        ),
      ),
    );
    return item;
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
    stopWarm();
    last = args;
    const active = document.activeElement as HTMLElement | null;
    const focused =
      active &&
      root.contains(active) &&
      (document.hasFocus() ? active.matches(':focus-visible') : keyboardFocus)
        ? active.dataset.focus
        : undefined;
    const visible = focused && active && inView(active);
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
    openMenuUp();
    if (!focused) return;
    for (const key of listFocusKeys(focused)) {
      const target = root.querySelector<HTMLElement>(
        `[data-focus="${CSS.escape(key)}"]:not(:disabled)`,
      );
      if (target) {
        target.focus({ preventScroll: true });
        // 項目だけを端に寄せるとメニューの残りと、どの行の操作かが隠れる。
        if (visible && !inView(target))
          (target.closest('.tl-head') ?? target).scrollIntoView({
            block: 'nearest',
          });
        break;
      }
    }
  }

  /** 開いたメニューが、一覧のスクロール枠の下端（無ければ窓の下端）からはみ出すなら、上向きに開く */
  function openMenuUp(): void {
    const m = root.querySelector<HTMLElement>('.tl-menu');
    if (!m) {
      menuFor = undefined;
      return;
    }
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
