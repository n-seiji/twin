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

export interface CommentBlock {
  kind: 'heading' | 'item' | 'text';
  /** item の先頭の印（"•" か "1."） */
  marker?: string;
  text: string;
}

const ITEM = /^(?:(-)|(\d+\.))\s+(.*)$/;

/**
 * Issue のコメントを、読みやすい最小限の形に分ける。空行で段落、`### ` は見出し、`- ` と `1. ` は箇条書き。
 * Markdown としては解釈しない（出力は呼び出し側が textContent で入れる）
 */
export function parseCommentBody(text: string): CommentBlock[][] {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n/)
    .map((paragraph) => {
      const blocks: CommentBlock[] = [];
      for (const line of paragraph.split('\n')) {
        if (!line.trim()) continue;
        const item = ITEM.exec(line.trim());
        if (line.startsWith('### '))
          blocks.push({ kind: 'heading', text: line.slice(4).trim() });
        else if (item)
          blocks.push({
            kind: 'item',
            marker: item[1] ? '•' : item[2],
            text: item[3]!,
          });
        else {
          const last = blocks.at(-1);
          if (last?.kind === 'text')
            blocks[blocks.length - 1] = {
              kind: 'text',
              text: `${last.text}\n${line}`,
            };
          else blocks.push({ kind: 'text', text: line });
        }
      }
      return blocks;
    })
    .filter((blocks) => blocks.length > 0);
}
