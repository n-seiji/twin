import type { RunEvent, Ticket } from '../shared/types';
import { agoLabel, boardColumns, repoHue, repoName, stageLabel } from './board';
import { el } from './dom';
import { describeAction, summarizeRun } from './run-view';

/** ボード（ホーム画面）の描画。値は必ず textContent で入れる */

/** repo を見分ける小さな色の四角。色は repo 名から決まる */
export function repoSquare(repo: string): HTMLElement {
  return el('i', {
    class: 'repo-square',
    style: `background:hsl(${repoHue(repo)} 45% 50%)`,
  });
}

function liveLine(events: RunEvent[]): string {
  const { current } = summarizeRun(events);
  if (current?.thought) return current.thought;
  return current?.action ? describeAction(current.action) : '作業しています';
}

function card(
  t: Ticket,
  running: boolean,
  events: RunEvent[],
  open: (id: string) => void,
): HTMLElement {
  const waiting = t.needsHuman && !running;
  return el(
    'div',
    {
      class: `card${waiting ? ' waiting' : ''}`,
      role: 'button',
      tabindex: '0',
      onclick: () => open(t.id),
      onkeydown: (e: Event) => {
        if ((e as KeyboardEvent).key === 'Enter') open(t.id);
      },
    },
    el('div', { class: 'card-title' }, t.title),
    el(
      'div',
      { class: 'card-meta' },
      el('span', { class: 'repo-tag' }, repoSquare(t.repo), repoName(t.repo)),
      el('span', {}, stageLabel(t.stage)),
    ),
    waiting
      ? el(
          'div',
          { class: 'card-wait' },
          el('strong', {}, '判断待ち'),
          el('span', {}, agoLabel(t.updatedAt)),
        )
      : null,
    running
      ? el(
          'div',
          { class: 'card-live' },
          el('i', { class: 'live-dot' }),
          el('span', {}, liveLine(events)),
        )
      : null,
  );
}

export function boardView(
  tickets: Ticket[],
  runningId: string | undefined,
  events: Map<string, RunEvent[]>,
  open: (id: string) => void,
): HTMLElement {
  return el(
    'div',
    { class: 'board' },
    ...boardColumns(tickets, runningId).map((c) =>
      el(
        'section',
        { class: `col col-${c.id}` },
        el(
          'header',
          { class: 'col-head' },
          el('h3', {}, c.title),
          el('span', { class: 'count' }, String(c.tickets.length)),
        ),
        el(
          'div',
          { class: 'col-cards' },
          ...c.tickets.map((t) =>
            card(t, t.id === runningId, events.get(t.id) ?? [], open),
          ),
        ),
      ),
    ),
  );
}
