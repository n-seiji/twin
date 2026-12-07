import type { RunState, Ticket } from '../shared/types';
import { groupByRepo, repoHue, repoName } from './home';
import { el } from './dom';

/** repo を見分ける小さな色の四角。色は repo 名から決まる */
export function repoSquare(repo: string): HTMLElement {
  return el('i', {
    class: 'repo-square',
    style: `background:hsl(${repoHue(repo)} 24% 56%)`,
  });
}

/** 左の一覧。repo を小さな見出しにして、その下にチケットを 1 行ずつ並べる。完了したものは repo ごとに畳む */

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

  const line = (t: Ticket) => {
    const waiting = waitingOf(t);
    const running = runningId === t.id;
    const ask = waiting ? headlineOf(t) : undefined;
    return el(
      'li',
      {
        class: `ticket${t.id === selected ? ' selected' : ''}${waiting ? ' waiting' : ''}`,
        title: `${t.repo}#${t.number} ${t.title}${ask ? `\n${ask}` : ''}`,
        onclick: () => select(t.id),
      },
      el('span', { class: 'ticket-num' }, `#${t.number}`),
      el('span', { class: 'ticket-name' }, t.title),
      waiting || running
        ? el('i', {
            class: `ticket-dot ${waiting ? 'waiting' : 'running'}`,
            role: 'img',
            'aria-label': waiting ? '判断待ち' : '実行中',
          })
        : null,
    );
  };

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
        waiting
          ? el(
              'span',
              { class: 'count yours', title: `判断待ち ${waiting}` },
              String(waiting),
            )
          : null,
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
