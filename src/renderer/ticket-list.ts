import type { RunState, Ticket } from '../shared/types';
import { groupByRepo, repoHue, repoName } from './home';
import { el } from './dom';

/** repo を見分ける小さな色の四角。色は repo 名から決まる */
export function repoSquare(repo: string): HTMLElement {
  return el('i', {
    class: 'repo-square',
    style: `background:hsl(${repoHue(repo)} 36% 52%)`,
  });
}

/** 左の一覧。repo を小さな見出しにして、その下にチケットを字下げして並べる。完了したものは repo ごとに畳む */

export function ticketGroups(args: {
  tickets: Ticket[];
  selected: string | undefined;
  runningId: RunState['running'];
  /** 判断待ちの相談の見出し（まだ読めていなければ undefined） */
  headlineOf: (t: Ticket) => string | undefined;
  /** 「完了」を開いている repo。描き直しても開閉を保つ */
  openDone: Set<string>;
  select: (id: string) => void;
}): HTMLElement[] {
  const { tickets, selected, runningId, headlineOf, openDone, select } = args;
  const waitingOf = (t: Ticket) => t.needsHuman && runningId !== t.id;

  const line = (t: Ticket) =>
    el(
      'li',
      {
        class: `ticket${t.id === selected ? ' selected' : ''}${waitingOf(t) ? ' waiting' : ''}`,
        title: `${t.repo}#${t.number} ${t.title}`,
        onclick: () => select(t.id),
      },
      runningId === t.id
        ? el('i', { class: 'live-dot' })
        : el('span', {
            class: `glyph${t.stage === 'done' ? ' done' : ''}`,
            'aria-hidden': 'true',
          }),
      el(
        'span',
        { class: 'ticket-text' },
        el('span', { class: 'ticket-name' }, `#${t.number} ${t.title}`),
        waitingOf(t) ? el('span', { class: 'flag' }, '判断待ち') : null,
        waitingOf(t) && headlineOf(t)
          ? el('span', { class: 'ticket-ask muted' }, headlineOf(t)!)
          : null,
      ),
    );

  return groupByRepo(tickets).map(({ repo, active, done }) => {
    const waiting = active.filter(waitingOf).length;
    const running = active.filter((t) => runningId === t.id).length;
    return el(
      'section',
      { class: 'group' },
      el(
        'h3',
        { title: repo },
        repoSquare(repo),
        el('span', { class: 'repo-name' }, repoName(repo)),
        waiting ? el('span', { class: 'flag' }, `判断待ち ${waiting}`) : null,
        running ? el('span', { class: 'count' }, `実行中 ${running}`) : null,
      ),
      el('ul', { class: 'tickets' }, ...active.map(line)),
      done.length
        ? el(
            'details',
            {
              class: 'done-group',
              open: openDone.has(repo) || done.some((t) => t.id === selected),
              ontoggle: (e: Event) => {
                const d = e.currentTarget as HTMLDetailsElement;
                if (d.open) openDone.add(repo);
                else openDone.delete(repo);
              },
            },
            el('summary', {}, `完了 ${done.length}`),
            el('ul', { class: 'tickets' }, ...done.map(line)),
          )
        : null,
    );
  });
}
