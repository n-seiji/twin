import type { KindDef } from '../shared/definitions';
import type {
  RunEvent,
  Stage,
  TicketComment,
  TicketKind,
} from '../shared/types';
import { markEl, type Mark } from './stage-mark';
import { localizeStages, stationName } from './home';
import { clear, el, rememberedDetails, type OpenState } from './dom';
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

/** 連続する tool は 1 つの <details> に畳む。最新のまとまりだけ開いておき、過去分は閉じたままにする */
function eventBody(
  entries: RunEvent[],
  latest: boolean,
  openState: OpenState,
  keyBase: string,
): Node[] {
  const nodes: Node[] = [];
  for (let i = 0; i < entries.length;) {
    const e = entries[i]!;
    if (e.kind === 'agent') {
      nodes.push(el('p', { class: 'thought' }, e.text));
      i++;
    } else if (e.kind === 'tool') {
      const first = i;
      const run: RunEvent[] = [];
      while (i < entries.length && entries[i]!.kind === 'tool')
        run.push(entries[i++]!);
      nodes.push(
        rememberedDetails(
          openState,
          `${keyBase}:tools:${first}`,
          latest && i === entries.length,
          { class: 'tools' },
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
  last: boolean,
): HTMLElement {
  const keyBase = stageKey(args.ticketId, r.stage);
  const parts: Node[] = [
    ...r.comments.map((c) => commentBody(commentText(c))),
    ...(r.current && args.running()
      ? [nowBox(r.events, args.openState, `${keyBase}:now-raw`)]
      : []
    ).filter((n): n is HTMLElement => n !== null),
    ...eventBody(r.events, last, args.openState, keyBase),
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
  return el('div', { class: 'rec-body' }, ...parts);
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
    return el(
      'li',
      { class: `rec-item${r.current ? ' current' : ''}` },
      r.stage ? markEl(args.markOf(r.stage, r.current), r.stage) : null,
      head,
      args.action?.(r.stage),
      open ? stationBody(args, r, last) : null,
    );
  };

  const redraw = () => {
    // 作り直すと、押した見出しからキーボードのフォーカスが外れるので、同じ見出しに戻す
    const focused = root.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.key
      : undefined;
    const records = args.records();
    clear(root, ...records.map((r, i) => item(r, i === records.length - 1)));
    if (focused)
      root
        .querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)
        ?.focus();
  };
  redraw();
  return { root, redraw };
}
