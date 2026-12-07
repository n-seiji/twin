import { describe, expect, it } from 'vitest';
import {
  liveLine,
  describeAction,
  firstLines,
  parseCommentBody,
  summarizeRun,
} from '../src/renderer/run-view';
import type { RunEvent } from '../src/shared/types';

let n = 0;
const ev = (
  kind: RunEvent['kind'],
  text: string,
  stage?: RunEvent['stage'],
): RunEvent => ({
  ticket: 'o/r#1',
  kind,
  text,
  stage,
  at: new Date(2026, 0, 1, 0, 0, n++).toISOString(),
});

describe('summarizeRun', () => {
  it('イベントが無ければ何も返さない', () => {
    expect(summarizeRun([])).toEqual({ current: undefined, stages: [] });
  });

  it('いま考えていることは最新の agent の文、直後の tool が操作になる', () => {
    const r = summarizeRun([
      ev('agent', '最初の考え', 'problem'),
      ev('tool', 'Read a.ts', 'problem'),
      ev('agent', '次の考え', 'problem'),
      ev('tool', 'Bash pnpm test', 'problem'),
    ]);
    expect(r.current).toEqual({
      stage: 'problem',
      thought: '次の考え',
      action: 'Bash pnpm test',
    });
  });

  it('考えの後に tool が無ければ操作は無い', () => {
    const r = summarizeRun([
      ev('agent', '前の考え', 'problem'),
      ev('tool', 'Read a.ts', 'problem'),
      ev('agent', '今の考え', 'problem'),
    ]);
    expect(r.current?.thought).toBe('今の考え');
    expect(r.current?.action).toBeUndefined();
  });

  it('stage が同じ連続したイベントを順にまとめる', () => {
    const r = summarizeRun([
      ev('stage', 'problem を進めます', 'problem'),
      ev('agent', 'a', 'problem'),
      ev('stage', 'AI レビュー', 'selection'),
      ev('tool', 'Read x', 'selection'),
      ev('info', '再開', 'problem'),
    ]);
    expect(r.stages.map((g) => [g.stage, g.entries.length])).toEqual([
      ['problem', 2],
      ['selection', 2],
      ['problem', 1],
    ]);
  });

  it('stage が無いイベントも 1 つのまとまりになる', () => {
    const r = summarizeRun([ev('info', 'はじめ'), ev('info', '続き')]);
    expect(r.stages).toHaveLength(1);
    expect(r.stages[0]?.stage).toBeUndefined();
  });

  it('入力の配列を書き換えない', () => {
    const input = [ev('agent', 'a', 'problem')];
    const copy = [...input];
    summarizeRun(input);
    expect(input).toEqual(copy);
  });
});

describe('liveLine（いま何をしているか）', () => {
  it('考えていることがあればそれ、無ければ操作の言い方、何も無ければ作業中', () => {
    expect(liveLine([ev('agent', '設計を読んでいます', 'problem')])).toBe(
      '設計を読んでいます',
    );
    expect(liveLine([ev('tool', 'Bash pnpm test', 'problem')])).toBe(
      'コマンドを実行しています',
    );
    expect(liveLine([])).toBe('作業しています');
  });
});

describe('describeAction', () => {
  it.each([
    ['Bash pnpm test', 'コマンドを実行しています'],
    ['Read src/a.ts', 'ファイルを調べています'],
    ['Glob **/*.ts', 'ファイルを調べています'],
    ['Grep foo', 'ファイルを調べています'],
    ['LS', 'ファイルを調べています'],
    ['Edit src/a.ts', 'ファイルを書き換えています'],
    ['Write a.md', 'ファイルを書き換えています'],
    ['MultiEdit a.ts', 'ファイルを書き換えています'],
    ['WebSearch twin', 'Web で調べています'],
    ['WebFetch https://example.com', 'Web で調べています'],
    ['StructuredOutput {}', '結果をまとめています'],
    ['TodoWrite {}', '作業しています'],
    ['', '作業しています'],
  ])('%s -> %s', (text, phrase) => {
    expect(describeAction(text)).toBe(phrase);
  });

  it('MCP の道具はサーバー名を出す', () => {
    expect(describeAction('mcp__sentry__search_issues {"q":"x"}')).toBe(
      '外部のサービス（sentry）を使っています',
    );
    expect(describeAction('mcp__claude_ai_Slack__slack_send_message {}')).toBe(
      '外部のサービス（claude_ai_Slack）を使っています',
    );
  });
});

describe('parseCommentBody', () => {
  const plain = (text: string) => [{ kind: 'plain', text }];

  it('空行で段落に分ける', () => {
    expect(parseCommentBody('一つ目\n続き\n\n二つ目')).toEqual([
      [{ kind: 'text', spans: plain('一つ目\n続き') }],
      [{ kind: 'text', spans: plain('二つ目') }],
    ]);
  });

  it('## と ### は見出し、- と N. は箇条書きの行にする', () => {
    expect(parseCommentBody('## 概要\n### 要約\n- a\n2. b\n本文')).toEqual([
      [
        { kind: 'heading', spans: plain('概要') },
        { kind: 'heading', spans: plain('要約') },
        { kind: 'item', marker: '•', spans: plain('a') },
        { kind: 'item', marker: '2.', spans: plain('b') },
        { kind: 'text', spans: plain('本文') },
      ],
    ]);
  });

  it('# から #### までを見出しにする', () => {
    expect(parseCommentBody('# a\n#### 背景\n##### x')).toEqual([
      [
        { kind: 'heading', spans: plain('a') },
        { kind: 'heading', spans: plain('背景') },
        { kind: 'text', spans: plain('##### x') },
      ],
    ]);
  });

  it('**太字** と `コード` を分け、印は外す', () => {
    expect(parseCommentBody('a **b** c `d` e')).toEqual([
      [
        {
          kind: 'text',
          spans: [
            { kind: 'plain', text: 'a ' },
            { kind: 'bold', text: 'b' },
            { kind: 'plain', text: ' c ' },
            { kind: 'code', text: 'd' },
            { kind: 'plain', text: ' e' },
          ],
        },
      ],
    ]);
  });

  it('閉じていない印はそのまま文字として残す', () => {
    expect(parseCommentBody('**a `b')).toEqual([
      [{ kind: 'text', spans: plain('**a `b') }],
    ]);
  });

  it('コードの中の ** は太字にしない', () => {
    expect(parseCommentBody('`**x**`')).toEqual([
      [{ kind: 'text', spans: [{ kind: 'code', text: '**x**' }] }],
    ]);
  });

  it('HTML はそのまま文字として残す', () => {
    expect(parseCommentBody('<b>x</b>')).toEqual([
      [{ kind: 'text', spans: plain('<b>x</b>') }],
    ]);
  });

  it('空なら段落は無い', () => {
    expect(parseCommentBody('  \n\n ')).toEqual([]);
  });
});

describe('firstLines', () => {
  it('先頭の n 行だけ返し、切ったかどうかを伝える。空行は数えない', () => {
    const text = ['a', '', 'b', 'c', 'd'].join('\n');
    expect(firstLines(text, 3)).toEqual({ text: 'a\n\nb\nc', cut: true });
    expect(firstLines(text, 10)).toEqual({ text, cut: false });
    expect(firstLines('', 3)).toEqual({ text: '', cut: false });
  });
});
