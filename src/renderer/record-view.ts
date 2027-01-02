import type { KindDef } from '../shared/definitions';
import type {
  RunEvent,
  Stage,
  TicketComment,
  TicketKind,
} from '../shared/types';
import { markEl, type Mark } from './stage-mark';
import { localizeStages, stationName } from './home';
import { el, rememberedDetails, restoreFocus, type OpenState } from './dom';
import { commentBody } from './body-view';
import {
  describeAction,
  emptyLogText,
  stripMarkers,
  currentActivity,
} from './run-view';
import { hasRecord, stationOpen, type StationRecord } from './record';

/** 段階ごとの記録の描画（チケットの面）。分身の文章は必ず textContent で入れる（commentBody も同じ） */

const eventLine = (e: RunEvent) =>
  el(
    'div',
    { class: `ev ev-${e.kind}` },
    el('time', {}, new Date(e.at).toLocaleTimeString()),
    ' ',
    e.kind === 'stage' ? localizeStages(e.text) : e.text,
  );

// 残っている行を外すと、その中のフォーカスと長文の折り返しが失われる。
function recordRows(parent: HTMLElement, rows: HTMLElement[]) {
  const children = parent.children;
  const keep = new Set<Element>(rows);
  for (const child of Array.from(children))
    if (!keep.has(child)) parent.removeChild(child);
  rows.forEach((row, i) => {
    const here = children[i];
    if (!here) parent.append(row);
    else if (here !== row) parent.insertBefore(row, here);
  });
}

// 同時刻に同じ道具を使うことがある。500行の先頭が落ちても、残る行から同じまとまりを引けるようにする。
let nextGroup = 0;
const groupKeys = new WeakMap<RunEvent, string>();

function toolGroup(key: string, openState: OpenState) {
  const summary = el('summary', { 'data-key': key });
  const details = el('details', { class: 'tools' }, summary);
  let expected = false;
  const remember = () => {
    if (details.open === expected) return;
    expected = details.open;
    openState.set(key, expected);
  };
  details.addEventListener('toggle', remember);
  return (lines: HTMLElement[], latest: boolean) => {
    // 操作の直後はまだ toggle が届いていないことがある。
    remember();
    expected = openState.get(key) ?? latest;
    if (details.open !== expected) details.open = expected;
    const label = `道具を ${lines.length} 回使った`;
    if (summary.textContent !== label) summary.textContent = label;
    recordRows(details, [summary, ...lines]);
    return details;
  };
}

function eventRows(openState: OpenState) {
  const lines = new WeakMap<RunEvent, HTMLElement>();
  const groups = new Map<string, ReturnType<typeof toolGroup>>();
  const line = (e: RunEvent) => {
    const previous = lines.get(e);
    if (previous) return previous;
    const node =
      e.kind === 'agent' ? el('p', { class: 'thought' }, e.text) : eventLine(e);
    lines.set(e, node);
    return node;
  };
  return (entries: RunEvent[], latest: boolean, keyBase: string) => {
    const rows: HTMLElement[] = [];
    for (let i = 0; i < entries.length;) {
      const first = entries[i]!;
      if (first.kind !== 'tool') {
        rows.push(line(first));
        i++;
        continue;
      }
      const key = groupKeys.get(first) ?? `${keyBase}:tools:${++nextGroup}`;
      const group = groups.get(key) ?? toolGroup(key, openState);
      groups.set(key, group);
      const run: HTMLElement[] = [];
      while (entries[i]?.kind === 'tool') {
        const e = entries[i++]!;
        groupKeys.set(e, key);
        run.push(line(e));
      }
      rows.push(group(run, latest && i === entries.length));
    }
    return rows;
  };
}

/** 実行中の、いま考えていること（最新の発言と、していること） */
function nowBox(
  events: RunEvent[],
  openState: OpenState,
  key: string,
): HTMLElement | null {
  const current = currentActivity(events);
  if (!current) return null;
  return el(
    'section',
    { class: 'now' },
    el('h3', {}, 'いま考えていること', el('i', { class: 'live-dot' })),
    el(
      'p',
      { class: 'now-thought' },
      current.thought ??
        (current.action ? describeAction(current.action) : '作業しています'),
    ),
    current.thought && current.action
      ? el('div', { class: 'now-action' }, describeAction(current.action))
      : null,
    current.action
      ? rememberedDetails(
          openState,
          key,
          false,
          { class: 'now-raw' },
          el('summary', { 'data-key': key }, '詳細'),
          el('pre', {}, current.action),
        )
      : null,
  );
}

const stageKey = (id: string, stage: Stage | undefined) =>
  `${id}:${stage ?? ''}`;

export interface RecordArgs {
  ticketId: string;
  kind: TicketKind | undefined;
  /** いま定義されている種類。省くと既定 */
  kinds?: readonly KindDef[];
  /** 記録の元。実行の記録が増えるたびに作り直す */
  records: () => StationRecord[];
  /** 段階の印。いまの段階は、動いているか、あなたを待っているか、止まっているかで変わる */
  markOf: (stage: Stage | undefined, current: boolean) => Mark;
  running: () => boolean;
  /** 本人に聞いている最中か（いまの段階を畳んで始める） */
  asking: boolean;
  /** 分身がもう動いたチケットか（空のときの案内の出し分け） */
  started: boolean;
  failed: () => boolean;
  /** 開閉の記憶（描き直しても、本人が開いた段階や畳んだ記録を保つ） */
  openState: OpenState;
  /** 段階の見出しの下に置く操作（レビューの段階の「PR を見る」）。描き直しのたびに呼ばれる */
  action?: (stage: Stage | undefined) => HTMLElement | null;
}

/** 記録コメントの先頭の見出し（「### 実装」）は、段階の名前と同じなので外す */
const commentText = (c: TicketComment) =>
  stripMarkers(c.body).replace(/^###\s.*\n+/, '');

function stationBody(
  args: RecordArgs,
  r: StationRecord,
  body: HTMLElement,
  events: HTMLElement[],
): HTMLElement {
  const keyBase = stageKey(args.ticketId, r.stage);
  const parts: HTMLElement[] = [
    ...r.comments.map((c) => commentBody(commentText(c))),
    ...(r.current && args.running()
      ? [nowBox(r.events, args.openState, `${keyBase}:now-raw`)]
      : []
    ).filter((n): n is HTMLElement => n !== null),
    ...events,
  ];
  if (!parts.length && r.current && !args.failed())
    parts.push(
      el(
        'p',
        { class: 'empty' },
        args.running()
          ? '分身が作業を始めています。記録がここに出てきます。'
          : emptyLogText(args.started),
      ),
    );
  recordRows(body, parts);
  return body;
}

/**
 * 段階の記録。通った段階は「段階名＋成果の 1 行」に畳み、押すと考えたこと・したこと（分身のコメントと実行の記録）が開く。
 * いまの段階は最初から開いている（本人に聞いているあいだを除く）。作り直すときは redraw を呼ぶ
 */
export function recordView(args: RecordArgs): {
  root: HTMLElement;
  redraw: () => void;
} {
  const { ticketId, kind, openState } = args;
  const root = el('ol', { class: 'rec' });

  const events = eventRows(openState);
  const stages = new Map<
    Stage | undefined,
    { li: HTMLElement; body: HTMLElement }
  >();
  const item = (r: StationRecord, last: boolean): HTMLElement => {
    const key = stageKey(ticketId, r.stage);
    const openable = hasRecord(r);
    const open =
      openable && stationOpen(r.current, args.asking, openState.get(key));
    const fixed = !openable || (r.current && !args.asking);
    const name = r.stage ? stationName(r.stage, kind, args.kinds) : 'その他';
    const head = fixed
      ? el('div', { class: 'rec-head' }, el('b', {}, name))
      : el(
          'button',
          {
            type: 'button',
            class: 'rec-head',
            'data-key': key,
            'aria-expanded': String(open),
            onclick: () => {
              openState.set(key, !open);
              redraw();
            },
          },
          el('b', {}, name),
          el('span', {}, r.outcome),
        );
    const stage = stages.get(r.stage) ?? {
      li: el('li'),
      body: el('div', { class: 'rec-body' }),
    };
    stages.set(r.stage, stage);
    const { li, body } = stage;
    const className = `rec-item${r.current ? ' current' : ''}`;
    if (li.className !== className) li.className = className;
    recordRows(
      li,
      [
        r.stage ? markEl(args.markOf(r.stage, r.current), r.stage) : null,
        head,
        args.action?.(r.stage),
        open ? stationBody(args, r, body, events(r.events, last, key)) : null,
      ].filter((node): node is HTMLElement => !!node),
    );
    return li;
  };

  const redraw = () => {
    const focused = root.contains(document.activeElement)
      ? (document.activeElement as HTMLElement)
      : undefined;
    const records = args.records();
    recordRows(
      root,
      records.map((r, i) => item(r, i === records.length - 1)),
    );
    restoreFocus(root, focused);
  };
  redraw();
  return { root, redraw };
}
