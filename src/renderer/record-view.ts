import type {
  RunEvent,
  Stage,
  TicketComment,
  TicketKind,
} from '../shared/types';
import type { Mark } from './diagram';
import { markEl } from './diagram-view';
import { localizeStages, stationName } from './home';
import { clear, el } from './dom';
import { commentBody } from './body-view';
import {
  describeAction,
  emptyLogText,
  stripMarkers,
  currentActivity,
} from './run-view';
import type { StationRecord } from './record';

/** 駅ごとの記録の描画（ダイヤの右の面）。分身の文章は必ず textContent で入れる（commentBody も同じ） */

const eventLine = (e: RunEvent) =>
  el(
    'div',
    { class: `ev ev-${e.kind}` },
    el('time', {}, new Date(e.at).toLocaleTimeString()),
    ' ',
    e.kind === 'stage' ? localizeStages(e.text) : e.text,
  );

/** 連続する tool は 1 つの <details> に畳む。最新のまとまりだけ開いておき、過去分は閉じたままにする */
function eventBody(entries: RunEvent[], latest: boolean): Node[] {
  const nodes: Node[] = [];
  for (let i = 0; i < entries.length; ) {
    const e = entries[i]!;
    if (e.kind === 'agent') {
      nodes.push(el('p', { class: 'thought' }, e.text));
      i++;
    } else if (e.kind === 'tool') {
      const run: RunEvent[] = [];
      while (i < entries.length && entries[i]!.kind === 'tool')
        run.push(entries[i++]!);
      nodes.push(
        el(
          'details',
          { class: 'tools', open: latest && i === entries.length },
          el('summary', {}, `道具を ${run.length} 回使った`),
          ...run.map(eventLine),
        ),
      );
    } else {
      nodes.push(eventLine(e));
      i++;
    }
  }
  return nodes;
}

/** 実行中の、いま考えていること（最新の発言と、していること） */
function nowBox(events: RunEvent[]): HTMLElement | null {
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
      ? el(
          'details',
          { class: 'now-raw' },
          el('summary', {}, '詳細'),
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
  /** 記録の元。実行の記録が増えるたびに作り直す */
  records: () => StationRecord[];
  /** 駅の印。いまの駅は、動いているか、あなたを待っているか、止まっているかで変わる */
  markOf: (stage: Stage | undefined, current: boolean) => Mark;
  running: () => boolean;
  /** 分身がもう動いたチケットか（空のときの案内の出し分け） */
  started: boolean;
  /** 開いている駅（描き直しても保つ） */
  expanded: Set<string>;
}

/** 記録コメントの先頭の見出し（「### 実装」）は、駅の名前と同じなので外す */
const commentText = (c: TicketComment) =>
  stripMarkers(c.body).replace(/^###\s.*\n+/, '');

/**
 * 駅の記録。通った駅は「駅名＋成果の 1 行」に畳み、押すと考えたこと・したこと（分身のコメントと実行の記録）が開く。
 * いまの駅は最初から開いている。作り直すときは redraw を呼ぶ
 */
export function recordView(args: RecordArgs): {
  root: HTMLElement;
  redraw: () => void;
} {
  const { ticketId, kind, expanded } = args;
  const root = el('ol', { class: 'rec' });

  const body = (r: StationRecord, last: boolean): HTMLElement => {
    const parts: Node[] = [
      ...r.comments.map((c) => commentBody(commentText(c))),
      ...(r.current && args.running() ? [nowBox(r.events)] : []).filter(
        (n): n is HTMLElement => n !== null,
      ),
      ...eventBody(r.events, last),
    ];
    if (!parts.length && r.current)
      parts.push(
        el(
          'p',
          { class: 'empty' },
          args.running()
            ? '分身が作業を始めています。記録がここに出てきます。'
            : emptyLogText(args.started),
        ),
      );
    return el('div', { class: 'rec-body' }, ...parts);
  };

  const redraw = () => {
    const records = args.records();
    clear(
      root,
      ...records.map((r, i) => {
        const open = r.current || expanded.has(stageKey(ticketId, r.stage));
        const name = r.stage ? stationName(r.stage, kind) : 'その他';
        const head = r.current
          ? el('div', { class: 'rec-head' }, el('b', {}, name))
          : el(
              'button',
              {
                type: 'button',
                class: 'rec-head',
                'aria-expanded': String(open),
                onclick: () => {
                  const key = stageKey(ticketId, r.stage);
                  if (!expanded.delete(key)) expanded.add(key);
                  redraw();
                },
              },
              el('b', {}, name),
              el('span', {}, r.outcome),
            );
        return el(
          'li',
          { class: `rec-item${r.current ? ' current' : ''}` },
          r.stage ? markEl(args.markOf(r.stage, r.current), r.stage) : null,
          head,
          open ? body(r, i === records.length - 1) : null,
        );
      }),
    );
  };
  redraw();
  return { root, redraw };
}
