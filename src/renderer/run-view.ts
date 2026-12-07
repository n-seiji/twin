import type { RunEvent, Stage } from '../shared/types';

export interface RunSummary {
  /** 最新の agent の文（考えていること）と、その後の最新の tool（している操作） */
  current?: { stage?: Stage; thought?: string; action?: string };
  /** stage が同じ連続したイベントのまとまり。同じ stage に戻ってきても別のまとまりにする（時系列を崩さない） */
  stages: { stage?: Stage; entries: RunEvent[] }[];
}

export function summarizeRun(events: RunEvent[]): RunSummary {
  const stages: RunSummary['stages'] = [];
  for (const e of events) {
    const last = stages[stages.length - 1];
    if (last && last.stage === e.stage) last.entries.push(e);
    else stages.push({ stage: e.stage, entries: [e] });
  }

  const thoughtAt = events.findLastIndex((e) => e.kind === 'agent');
  const action = events.slice(thoughtAt + 1).findLast((e) => e.kind === 'tool');
  const thought = thoughtAt >= 0 ? events[thoughtAt] : undefined;
  const source = thought ?? action;
  const current = source
    ? { stage: source.stage, thought: thought?.text, action: action?.text }
    : undefined;
  return { current, stages };
}

/** いま何をしているか。考えていることがあればそれ、無ければ操作の言い方 */
export function liveLine(events: RunEvent[]): string {
  const { current } = summarizeRun(events);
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
const HEADING = /^#{1,4}\s+/;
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
 * Issue のコメントや PR の説明を、読みやすい最小限の形に分ける。空行で段落、`#` から `####` は見出し、`- ` と `1. ` は箇条書き、行の中は `コード` と **太字** だけ。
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

/** 先頭の n 行（空行は数えない）。切ったかどうかも返す。PR の説明を相談の中で途中まで見せるのに使う */
export function firstLines(
  text: string,
  n: number,
): { text: string; cut: boolean } {
  const lines = text.trim() ? text.trim().split('\n') : [];
  let kept = 0;
  let end = 0;
  for (; end < lines.length && kept < n; end++) if (lines[end]!.trim()) kept++;
  return {
    text: lines.slice(0, end).join('\n'),
    cut: lines.slice(end).some((l) => l.trim()),
  };
}

/** まだ実行の記録が無いときの案内。ボタンの名前は、押すと何が起きるかと一緒に出す */
export function emptyLogText(started: boolean): string {
  return started
    ? '実行中の記録はまだありません。「続きを進める」を押すと、分身が Issue のコメントを読み直して、止まったところから進めます。'
    : 'まだ実行していません。「始める」を押すと、分身が Issue を読んで本当の課題を掘り下げ、結果を Issue のコメントに書きます。判断が必要なときだけ、あなたに聞きます。';
}

/** まだコメントが無いときの案内 */
export const EMPTY_COMMENTS_TEXT =
  '分身が書いたコメントと、あなたの返答がここに並びます。「始める」を押すと、最初のコメントが付きます。';
