import type {
  RunEvent,
  RunState,
  RunStatus,
  Stage,
  TicketKind,
} from '../shared/types';
import type { KindDef } from '../shared/definitions';
import { stationNoun, type ChatPosition } from './home';
import { paneScroll } from './ticket-details';
import { isActive } from './run-state';
import { CI_WAIT_TEXT, MERGEABLE_WAIT_TEXT } from './ci-wait';

export interface Activity {
  stage?: Stage;
  /** 最新の agent の文（考えていること） */
  thought?: string;
  /** その後の最新の tool（している操作） */
  action?: string;
}

/** いま何をしているか。考えていること（最新の agent の文）と、その後のしている操作。実行の記録が空なら undefined */
export function currentActivity(events: RunEvent[]): Activity | undefined {
  const thoughtAt = events.findLastIndex((e) => e.kind === 'agent');
  const action = events.slice(thoughtAt + 1).findLast((e) => e.kind === 'tool');
  const thought = thoughtAt >= 0 ? events[thoughtAt] : undefined;
  const source = thought ?? action;
  return source
    ? { stage: source.stage, thought: thought?.text, action: action?.text }
    : undefined;
}

/** いま何をしているか。考えていることがあればそれ、無ければ操作の言い方 */
export function liveLine(events: RunEvent[]): string {
  const current = currentActivity(events);
  if (current?.thought) return current.thought;
  return current?.action ? describeAction(current.action) : '作業しています';
}

/** tool の要約（"Bash pnpm test" のように先頭が道具の名前）を、操作の短い言い方にする */
export function describeAction(toolText: string): string {
  const name = toolText.trim().split(/\s+/)[0] ?? '';
  if (name.startsWith('mcp__'))
    return `外部のサービス（${name.split('__')[1] ?? ''}）を使っています`;
  switch (name) {
    case 'Bash':
      return 'コマンドを実行しています';
    case 'Read':
    case 'Glob':
    case 'Grep':
    case 'LS':
      return 'ファイルを調べています';
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
      return 'ファイルを書き換えています';
    case 'WebSearch':
    case 'WebFetch':
      return 'Web で調べています';
    case 'StructuredOutput':
      return '結果をまとめています';
    default:
      return '作業しています';
  }
}

export interface Span {
  kind: 'plain' | 'bold' | 'code';
  text: string;
}

export interface CommentBlock {
  kind: 'heading' | 'item' | 'text';
  /** item の先頭の印（"•" か "1."） */
  marker?: string;
  spans: Span[];
}

const ITEM = /^(?:(-)|(\d+\.))\s+(.*)$/;
const HEADING = /^#{1,6}\s+/;
// コードを先に取るので、`**x**` のようにコードの中の ** は太字にならない
const INLINE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*/g;

/** 行の中の `コード` と **太字** を分ける。閉じていない印はそのまま文字として残す */
function parseInline(text: string): Span[] {
  const spans: Span[] = [];
  let from = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > from)
      spans.push({ kind: 'plain', text: text.slice(from, m.index) });
    spans.push(
      m[1] !== undefined
        ? { kind: 'code', text: m[1] }
        : { kind: 'bold', text: m[2] as string },
    );
    from = m.index + m[0].length;
  }
  if (from < text.length) spans.push({ kind: 'plain', text: text.slice(from) });
  return spans;
}

/**
 * Issue のコメントや PR の説明を、読みやすい最小限の形に分ける。空行で段落、`#` から `######` は見出し、`- ` と `1. ` は箇条書き、行の中は `コード` と **太字** だけ。
 * Markdown としては解釈しない（出力は呼び出し側が textContent で入れる）
 */
export function parseCommentBody(text: string): CommentBlock[][] {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n/)
    .map((paragraph) => {
      const blocks: CommentBlock[] = [];
      let prose: string[] = [];
      const flush = () => {
        if (prose.length)
          blocks.push({ kind: 'text', spans: parseInline(prose.join('\n')) });
        prose = [];
      };
      for (const line of paragraph.split('\n')) {
        if (!line.trim()) continue;
        const item = ITEM.exec(line.trim());
        if (HEADING.test(line)) {
          flush();
          blocks.push({
            kind: 'heading',
            spans: parseInline(line.replace(HEADING, '').trim()),
          });
        } else if (item) {
          flush();
          blocks.push({
            kind: 'item',
            marker: item[1] ? '•' : item[2],
            spans: parseInline(item[3]!),
          });
        } else prose.push(line);
      }
      flush();
      return blocks;
    })
    .filter((blocks) => blocks.length > 0);
}

/** 分身が付けた目印（HTML コメントと <sub>）を除いて、人が読む本文だけにする */
export function stripMarkers(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<sub>[\s\S]*?<\/sub>/g, '')
    .trim();
}

/** まだ実行の記録が無いときの案内。ボタンの名前は、押すと何が起きるかと一緒に出す */
export function emptyLogText(started: boolean): string {
  return started
    ? '実行中の記録はまだありません。「続きを進める」を押すと、分身が Issue のコメントを読み直して、止まったところから進めます。'
    : 'まだ実行していません。「始める」を押すと、分身が Issue を読んで本当の課題を掘り下げ、結果を Issue のコメントに書きます。判断が必要なときだけ、あなたに聞きます。';
}

/** 実行が止まった理由の一言（チケットの右の面の実行の行） */
export const RUN_STATUS_TEXT: Record<string, string> = {
  done: '完了しました',
  escalated: '本人の判断待ちで止まりました',
  waiting: '本人の返答待ちです',
  waiting_ci: CI_WAIT_TEXT,
  waiting_mergeable: MERGEABLE_WAIT_TEXT,
  failed: '失敗しました',
  budget: '予算の上限で止まりました',
  cost_record:
    '費用の記録に問題があり停止しました。サイドバーの案内を確認し、修正後に続きを進めてください。',
  canceled: '中止しました',
  paused: '一区切りで止まりました。もう一度実行すると続きから進めます',
};

export type RecordEvent = RunEvent & { local?: true };

export function createRunRecords() {
  const logs = new Map<string, RecordEvent[]>();
  // 時刻が同じ行や 500 件を超えて先頭が落ちる場合も、今回届いた末尾の件数で切り分けられる。
  const counts = new Map<string, number>();
  const current = (id: string) => {
    const list = logs.get(id) ?? [];
    const count = counts.get(id);
    return count === undefined
      ? list
      : list.slice(Math.max(0, list.length - count));
  };
  return {
    get: (id: string) => logs.get(id),
    current,
    liveLine: (id: string) => liveLine(current(id)),
    begin(id: string) {
      counts.set(id, 0);
    },
    clear(id: string) {
      logs.set(id, []);
    },
    restore(id: string, log: RunEvent[]) {
      if (!logs.has(id)) logs.set(id, log);
    },
    append(e: RecordEvent) {
      const list = (logs.get(e.ticket) ?? []).concat(e).slice(-500);
      logs.set(e.ticket, list);
      counts.set(e.ticket, (counts.get(e.ticket) ?? 0) + 1);
    },
  };
}

export const runFailed = (state: RunState, id: string, localError: boolean) =>
  !isActive(state, id) && (state.last[id] === 'failed' || localError);

export function runResultText(
  status: RunStatus,
  events: readonly RecordEvent[],
  kind?: TicketKind,
  kinds?: readonly KindDef[],
): string {
  const result = RUN_STATUS_TEXT[status] ?? '';
  if (status !== 'failed') return result;
  const last = events.findLast((e) => !e.local && e.kind === 'error');
  if (!last) return result;
  const reason = last.text.replace(/\s+/g, ' ').trim();
  if (!reason) return result;
  const stage = last.stage ? stationNoun(last.stage, kind, kinds) + 'で' : '';
  return stage + result + '。' + reason;
}

/** 画面が隠れている間はフレームが来ない。次の描画では最後に選んでいた面の記録を読み直す。 */
export function recordFrame(
  draw: (id: string) => void,
  frame = requestAnimationFrame,
) {
  let pending: string | undefined;
  return (id: string) => {
    const scheduled = pending !== undefined;
    pending = id;
    if (scheduled) return;
    frame(() => {
      const ticket = pending!;
      pending = undefined;
      draw(ticket);
    });
  };
}

type ScrollBox = Pick<
  HTMLElement,
  'scrollHeight' | 'scrollTop' | 'clientHeight'
>;

const atRecordEnd = (body: ScrollBox) =>
  body.scrollHeight - body.scrollTop - body.clientHeight < 24;

interface RecordPane {
  body: ScrollBox;
  consult?: unknown;
  redrawRecord(): void;
}

/** 記録の描画で高さが変わるため、面の差し替えと同じフレームで、描いてからスクロールを決める。 */
export function createPaneUpdates(
  current: (id: string) => RecordPane | undefined,
  frame = requestAnimationFrame,
) {
  let pending:
    | {
        body: ScrollBox;
        atBottom: boolean;
        keep: number;
        position?: ChatPosition;
      }
    | undefined;
  let dirty: string | undefined;
  const schedule = recordFrame((id) => {
    const pane = current(id);
    const restore = pending?.body === pane?.body ? pending : undefined;
    const redraw = dirty === id;
    pending = undefined;
    dirty = undefined;
    if (!pane) return;

    const { body } = pane;
    const atBottom = restore?.atBottom ?? (!pane.consult && atRecordEnd(body));
    if (redraw) pane.redrawRecord();
    const position = restore?.position;
    if (position) {
      body.scrollTop = position.following ? body.scrollHeight : position.top;
      if (position.following) position.top = body.scrollTop;
    } else if (atBottom) body.scrollTop = body.scrollHeight;
    else if (restore) body.scrollTop = restore.keep;
  }, frame);
  return {
    redraw(id: string) {
      dirty = id;
      schedule(id);
    },
    restore(
      id: string,
      previous: RecordPane | undefined,
      next: RecordPane,
      reopened: boolean,
      position?: ChatPosition,
    ) {
      // 非表示中に何度も作り直した場合、直前の面はまだ先頭にいる。
      const prior = pending?.body === previous?.body ? pending : undefined;
      const scroll = paneScroll({
        reopened,
        hadConsult: Boolean(previous?.consult),
        consult: Boolean(next.consult),
        atBottom:
          prior?.atBottom ??
          (previous !== undefined && atRecordEnd(previous.body)),
      });
      pending = {
        body: next.body,
        atBottom: scroll === 'bottom',
        keep:
          scroll === 'top' ? 0 : (prior?.keep ?? previous?.body.scrollTop ?? 0),
        position,
      };
      schedule(id);
    },
  };
}
