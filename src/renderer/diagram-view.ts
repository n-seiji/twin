import { STAGE_LABEL, type Stage, type Ticket } from '../shared/types';
import type { Diagram, Mark, Row } from './diagram';
import { agoLabel, repoName } from './home';
import { el } from './dom';
import { kindMark } from './kind-mark';

/** ダイヤの左（全チケットの路線図）と、何も選んでいないときの右の面の描画。値は必ず textContent で入れる */

const MARK_TEXT: Record<Mark, string> = {
  passed: '通りました',
  working: '分身が作業中',
  judgement: 'あなたの判断待ち',
  gate: '関所であなたを待っています',
  paused: '止まっています',
  todo: 'まだ',
};

/** 駅の印。形で分ける: 丸は分身、四角はあなたの判断、二本線は関所 */
export const markEl = (mark: Mark, stage: Stage): HTMLElement =>
  el('i', {
    class: `mk ${mark}`,
    role: 'img',
    'aria-label': `${STAGE_LABEL[stage]}: ${MARK_TEXT[mark]}`,
  });

function noteLine(row: Row, liveLine: (id: string) => string): HTMLElement {
  return el(
    'span',
    { class: 'dg-note' },
    row.lead ? el('b', {}, row.lead) : null,
    row.lead && row.note ? ' ・ ' : null,
    row.state === 'running'
      ? el(
          'span',
          { class: 'live-line', 'data-ticket': row.ticket.id },
          liveLine(row.ticket.id),
        )
      : row.note,
  );
}

function rowButton(
  row: Row,
  selected: boolean,
  liveLine: (id: string) => string,
  select: (id: string) => void,
): HTMLElement {
  const t = row.ticket;
  return el(
    'button',
    {
      type: 'button',
      class: `dg-row${row.state === 'finished' ? ' fin' : ''}${selected ? ' sel' : ''}`,
      'aria-pressed': String(selected),
      onclick: () => select(t.id),
    },
    kindMark(t.kind),
    el('span', { class: 'dg-id', title: t.id }, row.label),
    el(
      'span',
      { class: 'dg-title' },
      el(
        'span',
        { class: 'dg-name', title: t.title },
        // 狭いと番号の列を消すので、題の前に出す
        el('span', { class: 'dg-id-inline' }, row.label),
        t.title,
      ),
      noteLine(row, liveLine),
    ),
    el(
      'span',
      { class: 'dg-track', 'aria-hidden': 'true' },
      ...row.cells.map((c) => {
        const lines = c.mark
          ? `${c.first ? '' : ' l'}${c.last ? '' : ' r'}${c.inkLeft ? ' il' : ''}${c.inkRight ? ' ir' : ''}`
          : c.line
            ? ` thru${c.inkLeft ? ' il' : ''}`
            : '';
        return el(
          'span',
          {
            class: `dg-cell${lines}`,
            title: STAGE_LABEL[c.stage],
          },
          c.mark ? markEl(c.mark, c.stage) : null,
        );
      }),
    ),
  );
}

/** 左の路線図。1 行 40px。駅の名前は、いちばん上の見出し行にだけ出す */
export function diagramMap(args: {
  diagram: Diagram;
  selected: string | undefined;
  liveLine: (id: string) => string;
  select: (id: string) => void;
}): HTMLElement {
  const { diagram, selected, liveLine, select } = args;
  return el(
    'div',
    {
      class: 'dg',
      style: `--n:${diagram.stations.length}`,
    },
    el(
      'div',
      { class: 'dg-cols', 'aria-hidden': 'true' },
      el('span'),
      el(
        'span',
        { class: 'dg-stations' },
        ...diagram.stations.map((s) => el('span', {}, STAGE_LABEL[s])),
      ),
    ),
    ...diagram.groups.flatMap((g) => [
      el('h3', { class: 'dg-kind' }, kindMark(g.kind), g.title),
      ...g.rows.map((r) =>
        rowButton(r, r.ticket.id === selected, liveLine, select),
      ),
    ]),
  );
}

function idleRunning(
  running: Ticket,
  liveLine: (id: string) => string,
  open: (id: string) => void,
  stop: () => void,
): HTMLElement {
  return el(
    'section',
    { class: 'idle-running' },
    el(
      'div',
      { class: 'row between' },
      el(
        'button',
        {
          type: 'button',
          class: 'link idle-id',
          onclick: () => open(running.id),
        },
        `${repoName(running.repo)}#${running.number}`,
      ),
      el(
        'button',
        { type: 'button', class: 'danger small', onclick: stop },
        '止める',
      ),
    ),
    el('p', { class: 'idle-title' }, running.title),
    el(
      'p',
      { class: 'live-line muted', 'data-ticket': running.id },
      liveLine(running.id),
    ),
  );
}

const idleRecent = (recent: Row[], open: (id: string) => void): HTMLElement =>
  el(
    'ul',
    { class: 'idle-recent' },
    ...recent.map((r) =>
      el(
        'li',
        {},
        el(
          'button',
          {
            type: 'button',
            class: 'idle-recent-row',
            onclick: () => open(r.ticket.id),
          },
          el('span', { class: 'idle-time' }, agoLabel(r.ticket.updatedAt)),
          el('span', { class: 'idle-id' }, r.label),
          el(
            'span',
            { class: 'idle-what' },
            r.lead ? `${r.lead}${r.note ? ` ・ ${r.note}` : ''}` : r.note,
          ),
        ),
      ),
    ),
  );

/**
 * 何も選んでいないときの右の面。いま分身が進めているもの（止めるボタン付き）と、最近動いたチケット。
 * 最近のものは、実行の記録（アプリを開き直すと空になる）ではなく、チケットの一覧が持つ更新の時刻から出す
 */
export function idlePane(args: {
  running: Ticket | undefined;
  liveLine: (id: string) => string;
  recent: Row[];
  open: (id: string) => void;
  stop: () => void;
}): HTMLElement {
  const { running, liveLine, recent, open, stop } = args;
  return el(
    'div',
    { class: 'pane-idle' },
    running ? idleRunning(running, liveLine, open, stop) : null,
    recent.length ? idleRecent(recent, open) : null,
  );
}
