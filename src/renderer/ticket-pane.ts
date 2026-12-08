import {
  KIND_NAME,
  TICKET_KINDS,
  type RunEvent,
  type Stage,
  type Ticket,
  type TicketComment,
  type TicketDetail,
  type TicketKind,
} from '../shared/types';
import { answerPanel } from './answer-panel';
import { commentBody, pullRequestSection } from './body-view';
import { currentMark, type Row } from './diagram';
import { markEl } from './diagram-view';
import { el, errorText } from './dom';
import { stationName } from './home';
import { commentAuthorLabel, shortTime, summarizeJourney } from './journey';
import { stationRecords } from './record';
import { recordView } from './record-view';
import { stripMarkers } from './run-view';

/** ダイヤの右の面（選んだチケット 1 件）の描画。値は必ず textContent で入れる */

const KIND_CHANGE_CONFIRM =
  '種類を変えると、段階を組み直して進め直します。変えますか？';

/** 種類の選択。選び直すと手順が変わるので、確かめてから変える。実行中は変えられない。種類が無い（振り分け前の）チケットには出さない */
function kindSelect(
  t: Ticket,
  running: boolean,
  refresh: () => void,
): HTMLElement | null {
  if (!t.kind) return null;
  const select = el(
    'select',
    {
      class: 'kind-tag',
      'aria-label': '種類',
      disabled: running,
      onchange: () => {
        if (!window.confirm(KIND_CHANGE_CONFIRM)) {
          select.value = t.kind ?? '';
          return;
        }
        select.disabled = true;
        window.twin
          .setTicketKind(t.id, select.value as TicketKind)
          .then(refresh, (e: unknown) => {
            select.value = t.kind ?? '';
            select.disabled = false;
            window.alert(errorText(e));
          });
      },
    },
    ...TICKET_KINDS.map((k) => el('option', { value: k }, KIND_NAME[k])),
  );
  select.value = t.kind;
  return select;
}

/** Issue 本人の文章（依頼）。長いときは数行で畳み、「全文を読む」で開く */
function requestSection(body: string): HTMLElement {
  const text = stripMarkers(body);
  const box = el(
    'div',
    { class: 'request-body clamped' },
    text ? commentBody(text) : el('p', { class: 'muted' }, '本文はありません'),
  );
  const toggle = el(
    'button',
    {
      type: 'button',
      class: 'link more',
      hidden: true,
      onclick: () => {
        const folded = box.classList.toggle('clamped');
        toggle.textContent = folded ? '全文を読む' : '閉じる';
      },
    },
    '全文を読む',
  );
  // 描いたあとで高さを測り、はみ出すときだけ畳んで見せる
  requestAnimationFrame(() => {
    if (box.scrollHeight > box.clientHeight + 1) toggle.hidden = false;
    else box.classList.remove('clamped');
  });
  return el(
    'section',
    { class: 'request' },
    el('h3', {}, 'Issue の本文'),
    box,
    toggle,
  );
}

function commentItem(c: TicketComment): HTMLElement {
  const kind = c.marker?.kind;
  return el(
    'li',
    {
      class: `comment${c.byTwin ? ' twin' : ' human'}${kind ? ` kind-${kind}` : ''}`,
    },
    el(
      'div',
      { class: 'row between muted' },
      el('span', {}, commentAuthorLabel(c)),
      el('time', {}, shortTime(c.createdAt)),
    ),
    commentBody(stripMarkers(c.body)),
    kind === 'decision'
      ? el(
          'div',
          { class: 'muted' },
          `賛成 ${c.thumbsUp} ・ 反対 ${c.thumbsDown}`,
        )
      : null,
  );
}

const openLink = (label: string, url: string) =>
  el(
    'a',
    {
      href: '#',
      onclick: (e: Event) => {
        e.preventDefault();
        void window.twin.openGitHub(url);
      },
    },
    label,
  );

/** そのチケットの駅の線。通った駅は塗り、いまの駅は印が変わり、これからの駅は中空 */
function stationLine(row: Row): HTMLElement {
  const kind = row.ticket.kind;
  return el(
    'ol',
    { class: 'pane-line' },
    ...row.cells
      .filter((c) => c.mark)
      .map((c) =>
        el(
          'li',
          {
            class:
              c.mark === 'passed' ? 'done' : c.mark === 'todo' ? '' : 'cur',
          },
          markEl(c.mark!, c.stage),
          stationName(c.stage, kind),
        ),
      ),
  );
}

export interface PaneArgs {
  detail: TicketDetail;
  row: Row;
  events: () => RunEvent[];
  /** 他のチケットが実行中で、このチケットは動かせない */
  busy: boolean;
  started: boolean;
  runNote: string;
  ciWaiting: boolean;
  /** 開いている駅（描き直しても保つ） */
  expanded: Set<string>;
  close: () => void;
  start: () => void;
  stop: () => void;
  /** 種類を変えたあと、読み直す */
  refresh: () => void;
}

export interface Pane {
  root: HTMLElement;
  body: HTMLElement;
  /** 本人の返答待ちのとき、その答える欄 */
  consult: HTMLElement | undefined;
  runButton: HTMLButtonElement | undefined;
  runNote: HTMLElement;
  /** 実行の記録が増えたので、駅の記録を作り直す */
  redrawRecord: () => void;
}

export function ticketPane(args: PaneArgs): Pane {
  const { detail, row, events } = args;
  const t = detail.ticket;
  const running = row.state === 'running';
  // 実行中は、Issue のラベルがまだ残っていても答えさせない
  const answering = t.state === 'open' && t.needsHuman && !running;

  const runNote = el('span', { class: 'muted' }, args.runNote);
  const runButton =
    running || t.stage === 'done' || t.state === 'closed' || answering
      ? undefined
      : el(
          'button',
          { type: 'button', disabled: args.busy, onclick: args.start },
          args.started ? '続きを進める' : '始める',
        );
  const journey = summarizeJourney(
    t,
    detail.comments,
    detail.pullRequests,
    args.ciWaiting,
  );

  const record = recordView({
    ticketId: t.id,
    kind: t.kind,
    records: () => stationRecords(t, detail.comments, events()),
    markOf: (stage: Stage | undefined, current: boolean) =>
      row.cells.find((c) => c.stage === stage)?.mark ??
      (current ? currentMark(row.state) : 'passed'),
    running: () => running,
    started: args.started,
    expanded: args.expanded,
  });

  const consult = answering
    ? el(
        'section',
        { class: 'pane-consult' },
        answerPanel(
          t,
          detail.comments,
          detail.pullRequests,
          detail.permit,
          detail.operations,
          detail.canOpenPullRequest,
        ),
      )
    : undefined;

  const head = el(
    'header',
    { class: 'pane-head' },
    el(
      'div',
      { class: 'pane-meta' },
      el('span', { class: 'pane-id' }, row.label),
      kindSelect(t, running, args.refresh),
      openLink('Issue', t.url),
      ...detail.pullRequests.map((p) => openLink(`PR #${p.number}`, p.url)),
      t.state === 'closed' ? el('span', {}, '閉じています') : null,
      el(
        'button',
        {
          type: 'button',
          class: 'secondary small pane-close',
          onclick: args.close,
        },
        '閉じる',
      ),
    ),
    el('h2', { class: 'ticket-title' }, t.title),
    journey.length
      ? el('ul', { class: 'journey' }, ...journey.map((l) => el('li', {}, l)))
      : null,
    stationLine(row),
    el(
      'div',
      { class: 'row run-row' },
      running
        ? el(
            'button',
            { type: 'button', class: 'danger', onclick: args.stop },
            '中止',
          )
        : runButton,
      runNote,
    ),
  );

  const body = el(
    'div',
    { class: 'pane-body' },
    requestSection(t.body),
    record.root,
    // 相談に答えるときは、PR は相談の中に出している
    pullRequestSection(
      answering ? [] : detail.pullRequests,
      detail.pullRequestErrors,
    ),
    detail.comments.length
      ? el(
          'details',
          { class: 'pane-comments' },
          el('summary', {}, `Issue のコメント ${detail.comments.length} 件`),
          el('ol', { class: 'comments' }, ...detail.comments.map(commentItem)),
        )
      : null,
    consult ?? null,
  );

  return {
    root: el('div', { class: 'pane-ticket' }, head, body),
    body,
    consult,
    runButton,
    runNote,
    redrawRecord: record.redraw,
  };
}
