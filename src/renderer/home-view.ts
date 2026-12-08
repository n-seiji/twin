import type { RunEvent, Ticket } from '../shared/types';
import {
  entryViews,
  statusRow,
  type ConversationDeps,
} from './conversation-view';
import {
  consultationView,
  isApplying,
  replyTarget,
  reportNotice,
  type ConsultDeps,
} from './consult-view';
import type { Consultation } from './consultation-queue';
import { clear, el } from './dom';
import { repoName, stageNow } from './home';
import { replyBox, type ReplyScope } from './reply-box';
import type { FlowChange, ReplyFlow } from './reply-flow';
import { liveLine } from './run-view';

/**
 * ホームは 1 本の会話。会話の履歴、いまの相談、相談が無いときは分身がいま進めているもの、一番下に 1 つの入力欄。
 * 入力欄と会話の外枠は 1 度だけ作り、一覧の読み直しや実行の知らせで描き直すのは会話の中身だけ
 * （入力の文字、フォーカス、スクロールの位置を、描き直しで失わない）
 */

const EXAMPLES = (tickets: Ticket[]): string[] => {
  const n = tickets.find(
    (t) => t.stage !== 'done' && t.state === 'open',
  )?.number;
  return [
    n === undefined ? '止まっているものはある？' : `#${n} はなぜ止まった？`,
    'いま何をしてる？',
    '今日は何をした？',
  ];
};

export interface HomeArgs {
  tickets: Ticket[];
  runningId: string | undefined;
  /** 実行の記録（いま何をしているかの元） */
  eventsOf: (id: string) => RunEvent[];
  open: (id: string) => void;
  /** 相談の列（先頭が、いま本人に来ている 1 つ） */
  queue: Consultation[];
  consult: ConsultDeps;
  /** 先頭の相談を、列の後ろへ回す */
  defer: (c: Consultation) => void;
}

/** 分身がいま進めているもの。1 行が、そのチケットをダイヤで開くボタン */
function workingRows(args: HomeArgs): HTMLElement {
  const running = args.tickets.filter((t) => t.id === args.runningId);
  return el(
    'section',
    { class: 'home-working' },
    el('h4', { class: 'cv-label' }, '分身がいま進めているもの'),
    running.length
      ? el(
          'div',
          {},
          ...running.map((t) =>
            el(
              'button',
              {
                type: 'button',
                class: 'working-row',
                onclick: () => args.open(t.id),
              },
              el(
                'span',
                { class: 'working-id' },
                `${repoName(t.repo)}#${t.number}`,
              ),
              el('span', { class: 'working-stage' }, stageNow(t)),
              el(
                'span',
                { class: 'live-line', 'data-ticket': t.id },
                liveLine(args.eventsOf(t.id)),
              ),
            ),
          ),
        )
      : el('p', { class: 'muted' }, 'いま動いているものはありません'),
  );
}

export interface Home {
  root: HTMLElement;
  render: (args: HomeArgs, change?: FlowChange) => void;
}

export function mountHome(
  flow: ReplyFlow,
  conversation: ConversationDeps,
): Home {
  const col = el('div', { class: 'conv-col' });
  const scroll = el('div', { class: 'conv-scroll' }, col);
  const box = replyBox(flow, '分身への返事、質問、頼みごと');
  const root = el(
    'div',
    { class: 'conv' },
    scroll,
    el(
      'div',
      { class: 'conv-foot' },
      el('div', { class: 'conv-col' }, box.root),
    ),
  );
  let lastKey: string | undefined;
  let lastEnd: unknown;

  function render(args: HomeArgs, change?: FlowChange): void {
    const { entries } = flow.state();
    const current = args.queue[0];
    const target = current && replyTarget(current, args.consult);
    const at = target
      ? Math.min(flow.anchor(target.key), entries.length)
      : entries.length;
    const shown = consultationView(current, args.consult);
    const top = scroll.scrollTop;
    const end = entries.at(-1);
    clear(
      col,
      reportNotice(args.consult.redraw),
      ...entryViews(entries.slice(0, at), conversation),
      shown,
      ...entryViews(entries.slice(at), conversation),
      statusRow(flow),
      !shown && !isApplying() ? workingRows(args) : null,
    );
    const scope: ReplyScope = !current
      ? { kind: 'none' }
      : target
        ? { kind: 'ready', target }
        : { kind: 'loading' };
    box.update({
      scope,
      later:
        current && args.queue.length > 1 && !isApplying()
          ? () => args.defer(current)
          : undefined,
      examples: EXAMPLES(args.tickets),
    });
    // 新しい相談や、読み込んだ会話では、相談の頭が見える所へ。発言が増えたら一番下へ。
    // それ以外（60 秒ごとの読み直しなど）は、いまの位置のまま
    const key = target?.key;
    if (shown && (key !== lastKey || change === 'history'))
      scroll.scrollTop = Math.max(0, shown.offsetTop - 8);
    else if (end !== lastEnd && change !== 'history')
      scroll.scrollTop = scroll.scrollHeight;
    else scroll.scrollTop = top;
    lastKey = key;
    lastEnd = end;
  }

  return { root, render };
}
