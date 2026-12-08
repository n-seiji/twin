import {
  KIND_NAME,
  type RunEvent,
  type Ticket,
  type TicketAsk,
} from '../shared/types';
import {
  agoLabel,
  repoHue,
  repoName,
  homeBoard,
  stageNow,
  type WaitingRow,
} from './home';
import {
  consultationCard,
  isApplying,
  reportNotice,
  type CardDeps,
} from './consultation-card';
import type { Consultation } from './consultation-queue';
import { track, type RowStatus } from './track-view';
import { recommendWords } from '../shared/escalation';
import { el } from './dom';
import { liveLine } from './run-view';

/** repo を見分ける小さな色の四角。色は repo 名から決まる */
const repoSquare = (repo: string): HTMLElement =>
  el('i', {
    class: 'repo-square',
    style: `background:hsl(${repoHue(repo)} 24% 56%)`,
  });

/** ホーム画面の描画（何も選んでいないとき）。値は必ず textContent で入れる。どの課題がどの段階か、誰の番か、何を聞かれているかを 1 画面で見せる */

/** 行は 2 行。1 行目は題、2 行目は番号、repo の色の四角と種類（種類が無ければ repo 名）、ask。右に段階の点と線、いまの段階の名前。行ぜんたいが、そのチケットを開くボタン */
function row(
  t: Ticket,
  status: RowStatus,
  ask: Array<HTMLElement | string | null>,
  open: (id: string) => void,
): HTMLElement {
  return el(
    'button',
    {
      type: 'button',
      class: `home-row ${status}`,
      onclick: () => open(t.id),
    },
    el(
      'span',
      { class: 'row-body' },
      el('span', { class: 'row-title', title: t.title }, t.title),
      el(
        'span',
        { class: 'row-sub' },
        el('span', { class: 'row-num' }, `#${t.number}`),
        el(
          'span',
          { class: 'row-repo', title: t.repo },
          repoSquare(t.repo),
          t.kind ? KIND_NAME[t.kind] : repoName(t.repo),
        ),
        el('span', { class: 'row-ask' }, ...ask),
      ),
    ),
    el(
      'span',
      { class: 'row-side' },
      track(t, status),
      el('span', { class: 'row-stage' }, stageNow(t)),
    ),
  );
}

function waitingRow(r: WaitingRow, open: (id: string) => void): HTMLElement {
  return row(
    r.ticket,
    'waiting',
    [
      el('span', { class: 'ask-headline', title: r.headline }, r.headline),
      r.recommended
        ? el(
            'span',
            { class: 'ask-reco', title: r.recommended },
            el(
              'span',
              { class: 'ask-label' },
              recommendWords(r.recommendedBy).tag,
            ),
            ` ${r.recommended}`,
          )
        : null,
    ],
    open,
  );
}

function group(
  title: string,
  count: number,
  mod: string,
  ...rows: HTMLElement[]
): HTMLElement {
  return el(
    'section',
    { class: `home-section ${mod}` },
    el(
      'h3',
      { class: 'home-head' },
      title,
      el('span', { class: 'count' }, String(count)),
    ),
    ...rows,
  );
}

const summaryItem = (label: string, n: number, mod: string) =>
  el('span', { class: `summary-item ${mod}` }, label, el('b', {}, String(n)));

export function homeView(args: {
  tickets: Ticket[];
  runningId: string | undefined;
  askOf: (t: Ticket) => TicketAsk | undefined;
  ciWaitingId: string | undefined;
  /** 実行を見始めた時刻（ISO）。分からなければ undefined */
  runningSince: (id: string) => string | undefined;
  /** 実行の記録（いま何をしているかの元） */
  eventsOf: (id: string) => RunEvent[];
  open: (id: string) => void;
  /** 相談の列（先頭が、いま本人に来ている 1 つ） */
  queue: Consultation[];
  card: CardDeps;
  /** 判断待ちをすべて見る、を開いているか */
  showAll: boolean;
  toggleShowAll: () => void;
}): HTMLElement {
  const {
    queue,
    card,
    showAll,
    toggleShowAll,
    tickets,
    runningId,
    askOf,
    ciWaitingId,
    runningSince,
    eventsOf,
    open,
  } = args;
  const { counts, yours, running, stopped, done } = homeBoard(
    tickets,
    runningId,
    askOf,
  );
  const current = queue[0];
  const applyingNow = isApplying();
  const summary = [
    counts.running ? summaryItem('実行中', counts.running, 'running') : null,
    stopped.length ? summaryItem('止まっている', stopped.length, '') : null,
  ].filter((n): n is HTMLElement => n !== null);
  return el(
    'div',
    { class: 'home' },
    reportNotice(card.redraw),
    queue.length > 1 && !applyingNow
      ? el('p', { class: 'home-after' }, `このあとに ${queue.length - 1} 件`)
      : null,
    consultationCard(current, card, queue.length > 1),
    !current && !applyingNow
      ? el('p', { class: 'home-none' }, 'いま相談はありません')
      : null,
    summary.length ? el('div', { class: 'home-summary' }, ...summary) : null,
    counts.yours
      ? el(
          'section',
          { class: 'home-section home-all' },
          el(
            'button',
            {
              type: 'button',
              class: 'link',
              'aria-expanded': String(showAll),
              onclick: toggleShowAll,
            },
            `判断待ちをすべて見る (${counts.yours})`,
          ),
        )
      : null,
    ...(showAll
      ? yours.map((g) =>
          group(
            g.title,
            g.rows.length,
            'is-yours',
            ...g.rows.map((r) => waitingRow(r, open)),
          ),
        )
      : []),
    running.length
      ? group(
          '動いているもの',
          running.length,
          '',
          ...running.map((t) => {
            const since = runningSince(t.id);
            return row(
              t,
              'running',
              [
                el('i', { class: 'live-dot' }),
                el(
                  'span',
                  { class: 'live-line', 'data-ticket': t.id },
                  liveLine(eventsOf(t.id)),
                ),
                since
                  ? el('span', { class: 'ask-since' }, `${agoLabel(since)}から`)
                  : null,
              ],
              open,
            );
          }),
        )
      : null,
    stopped.length
      ? group(
          '止まっているもの',
          stopped.length,
          '',
          ...stopped.map((t) =>
            row(
              t,
              'idle',
              [
                t.id === ciWaitingId
                  ? 'CI の結果待ち'
                  : `${stageNow(t)}で止まっています・${agoLabel(t.updatedAt)}`,
              ],
              open,
            ),
          ),
        )
      : null,
    done.length
      ? el(
          'details',
          { class: 'home-section home-done' },
          el('summary', { class: 'home-head' }, `完了 ${done.length} 件`),
          ...done.map((t) =>
            row(
              t,
              'idle',
              [
                `${t.state === 'closed' ? 'Issue を閉じました' : '完了'}・${agoLabel(t.updatedAt)}`,
              ],
              open,
            ),
          ),
        )
      : null,
  );
}
