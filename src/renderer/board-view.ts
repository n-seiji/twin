import { KIND_NAME, type RunEvent, type Ticket } from '../shared/types';
import { boardColumns, type BoardCard } from './board';
import { repoName } from './home';
import { el } from './dom';
import { liveLine } from './run-view';
import { repoSquare } from './ticket-list';

/** ボード（すべてを段階ごとに見る画面）の描画。値は必ず textContent で入れる。1 つの画面に全チケットを段階の列で並べる */

const STATE_TEXT: Record<BoardCard['state'], string> = {
  waiting: 'あなたの判断待ち',
  running: '実行中',
  stopped: '止まっています',
  finished: '完了',
};

/** カードの最後の行。状態の印（丸）と、判断待ちなら聞かれていること、実行中ならいま何をしているか、止まっているなら理由、終わっていれば結果 */
function statusLine(c: BoardCard, events: RunEvent[]): HTMLElement {
  const text =
    c.state === 'waiting'
      ? el('span', { class: 'card-text' }, c.headline ?? c.ticket.title)
      : c.state === 'running'
        ? el(
            'span',
            { class: 'card-text live-line', 'data-ticket': c.ticket.id },
            liveLine(events),
          )
        : el('span', { class: 'card-text' }, c.note ?? '');
  return el(
    'span',
    { class: 'card-status' },
    el('i', {
      class: `card-dot ${c.state}`,
      role: 'img',
      'aria-label': STATE_TEXT[c.state],
    }),
    text,
  );
}

function card(
  c: BoardCard,
  showRepo: boolean,
  events: RunEvent[],
  open: (id: string) => void,
): HTMLElement {
  const t = c.ticket;
  return el(
    'button',
    {
      type: 'button',
      class: `card ${c.state}`,
      onclick: () => open(t.id),
    },
    el(
      'span',
      { class: 'card-meta' },
      el('span', { class: 'row-num' }, `#${t.number}`),
      showRepo
        ? el(
            'span',
            { class: 'row-repo', title: t.repo },
            repoSquare(t.repo),
            repoName(t.repo),
          )
        : null,
      t.kind ? el('span', {}, KIND_NAME[t.kind]) : null,
    ),
    el('span', { class: 'card-title', title: t.title }, t.title),
    statusLine(c, events),
  );
}

const summaryItem = (label: string, n: number, mod: string) =>
  n > 0
    ? el(
        'span',
        { class: `summary-item ${mod}` },
        label,
        el('b', {}, String(n)),
      )
    : null;

export function boardView(args: {
  tickets: Ticket[];
  runningId: string | undefined;
  askOf: Parameters<typeof boardColumns>[2];
  ciWaitingId: string | undefined;
  eventsOf: (id: string) => RunEvent[];
  open: (id: string) => void;
  /** 完了の列の「ほか N 件」を開いているか */
  expandDone: boolean;
  toggleDone: () => void;
}): HTMLElement {
  const { tickets, runningId, askOf, ciWaitingId, eventsOf, open } = args;
  const { columns, summary } = boardColumns(
    tickets,
    runningId,
    askOf,
    ciWaitingId,
    args.expandDone,
  );
  const showRepo = new Set(tickets.map((t) => t.repo)).size > 1;
  const counts = [
    summaryItem('あなたの番', summary.yours, 'yours'),
    summaryItem('実行中', summary.running, 'running'),
    summaryItem('止まっている', summary.stopped, ''),
  ].filter((n): n is HTMLElement => n !== null);
  return el(
    'div',
    { class: 'board-screen' },
    counts.length ? el('div', { class: 'board-summary' }, ...counts) : null,
    el(
      'div',
      { class: 'board' },
      ...columns.map((col) =>
        el(
          'section',
          {
            class: `col${col.cards.length ? '' : ' is-empty'}`,
            'aria-label': col.label,
          },
          el(
            'h3',
            { class: 'col-head' },
            col.label,
            el(
              'span',
              { class: 'count' },
              String(col.cards.length + (args.expandDone ? 0 : col.over)),
            ),
          ),
          col.cards.length
            ? el(
                'div',
                { class: 'col-cards' },
                ...col.cards.map((c) =>
                  card(c, showRepo, eventsOf(c.ticket.id), open),
                ),
                col.over > 0
                  ? el(
                      'button',
                      {
                        type: 'button',
                        class: 'link col-more',
                        'aria-expanded': String(args.expandDone),
                        onclick: args.toggleDone,
                      },
                      args.expandDone ? '畳む' : `ほか ${col.over} 件`,
                    )
                  : null,
              )
            : null,
        ),
      ),
    ),
  );
}
