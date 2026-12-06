import type { RunEvent, Ticket } from '../shared/types';
import {
  agoLabel,
  boardColumns,
  cardStatusLine,
  repoHue,
  repoName,
} from './board';
import { el } from './dom';
import { describeAction, summarizeRun } from './run-view';

/** ボード（ホーム画面）の描画。値は必ず textContent で入れる */

/** repo を見分ける小さな色の四角。色は repo 名から決まる */
export function repoSquare(repo: string): HTMLElement {
  return el('i', {
    class: 'repo-square',
    style: `background:hsl(${repoHue(repo)} 36% 52%)`,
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
  headline: string | undefined,
  ciWaiting: boolean,
  open: (id: string) => void,
): HTMLElement {
  const waiting = t.needsHuman && !running;
  return el(
    'div',
    {
      class: `card${waiting ? ' waiting' : ''}`,
      role: 'button',
      tabindex: '0',
      'aria-label': `${waiting ? 'あなたの番: ' : ''}${t.title}`,
      onclick: () => open(t.id),
      onkeydown: (e: Event) => {
        if ((e as KeyboardEvent).key === 'Enter') open(t.id);
      },
    },
    waiting
      ? el(
          'div',
          { class: 'card-flag' },
          el('span', { class: 'flag' }, '判断待ち'),
          el('time', { class: 'ago' }, agoLabel(t.updatedAt)),
        )
      : null,
    el('div', { class: 'card-title' }, `#${t.number} ${t.title}`),
    waiting && headline ? el('div', { class: 'card-ask' }, headline) : null,
    el(
      'div',
      { class: 'card-meta' },
      el('span', { class: 'repo-tag' }, repoSquare(t.repo), repoName(t.repo)),
      el('span', {}, cardStatusLine(t, waiting, ciWaiting && !running)),
    ),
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
  headlineOf: (t: Ticket) => string | undefined,
  ciWaitingId: string | undefined,
  open: (id: string) => void,
): HTMLElement {
  return el(
    'div',
    { class: 'board' },
    ...boardColumns(tickets, runningId).map((c) =>
      el(
        'section',
        { class: `col col-${c.id}${c.tickets.length ? '' : ' is-empty'}` },
        el(
          'header',
          { class: 'col-head' },
          el('h3', {}, c.title),
          el(
            'span',
            {
              class: `count${c.id === 'yours' && c.tickets.length ? ' hot' : ''}`,
            },
            String(c.tickets.length),
          ),
        ),
        // 空の列は見出しの高さまで畳む（件数 0 が「なし」を表す）
        c.tickets.length
          ? el(
              'div',
              { class: 'col-cards' },
              ...c.tickets.map((t) =>
                card(
                  t,
                  t.id === runningId,
                  events.get(t.id) ?? [],
                  headlineOf(t),
                  t.id === ciWaitingId,
                  open,
                ),
              ),
            )
          : null,
      ),
    ),
  );
}
