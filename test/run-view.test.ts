import { describe, expect, it } from 'vitest';
import {
  createRunRecords,
  runResultText,
  recordFrame,
  createPaneUpdates,
  runFailed,
  RUN_STATUS_TEXT,
  liveLine,
  describeAction,
  parseCommentBody,
  currentActivity,
} from '../src/renderer/run-view';
import { createConsultPositions } from '../src/renderer/home';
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

describe('実行ごとの記録', () => {
  const id = 'o/r#1';

  it('CI の自動再開では前の記録を残し、同じ時刻に届いた今回の失敗だけを理由にする', () => {
    const records = createRunRecords();
    const log = Array.from({ length: 59 }, () => ev('agent', '考え'));
    const old = ev('error', '前の失敗');
    records.restore(id, [...log, old]);
    records.begin(id);
    expect(records.get(id)).toEqual([...log, old]);
    expect(runResultText('failed', records.current(id))).toBe('失敗しました');
    records.append({ ...old, text: '今回の失敗' });
    expect(runResultText('failed', records.current(id))).toBe(
      '失敗しました。今回の失敗',
    );
  });

  it('再開直後の一行に前回の考えを出さず、今回の操作と発言に更新する', () => {
    const records = createRunRecords();
    records.append(ev('agent', '前のファイルを読みます'));
    records.begin(id);
    expect(records.liveLine(id)).toBe('作業しています');
    records.append(ev('tool', 'Bash pnpm test'));
    expect(records.liveLine(id)).toBe('コマンドを実行しています');
    records.append(ev('agent', 'テスト結果を確認します'));
    expect(records.liveLine(id)).toBe('テスト結果を確認します');
  });

  it('許可して答えた直後に実行が始まっても許可の記録を残す', () => {
    const records = createRunRecords();
    const permit = ev('info', '許可を作りました');
    records.append(permit);
    records.begin(id);
    const next = ev('stage', '実装を進めています');
    records.append(next);
    expect(records.get(id)).toEqual([permit, next]);
  });

  it('開き直したときに実行中でも保存した記録を読み戻し、前の失敗を理由にしない', () => {
    const records = createRunRecords();
    records.begin(id);
    expect(records.get(id)).toBeUndefined();
    const log = [ev('error', '以前の失敗'), ev('agent', '作業中')];
    records.restore(id, log);
    expect(records.get(id)).toEqual(log);
    expect(records.current(id)).toEqual([]);
  });

  it('500 件を超えて先頭を切り詰めても、今回の記録の範囲を保つ', () => {
    const records = createRunRecords();
    records.restore(
      id,
      Array.from({ length: 500 }, () => ev('error', '以前')),
    );
    records.begin(id);
    const error = ev('error', '今回');
    records.append(error);
    expect(records.current(id)).toEqual([error]);
    for (let i = 0; i < 500; i++) records.append(ev('info', '続き'));
    expect(records.current(id)).toHaveLength(500);
    expect(runResultText('failed', records.current(id))).toBe('失敗しました');
  });
});

describe('currentActivity', () => {
  it('イベントが無ければ何も返さない', () => {
    expect(currentActivity([])).toBeUndefined();
  });

  it('いま考えていることは最新の agent の文、直後の tool が操作になる', () => {
    const r = currentActivity([
      ev('agent', '最初の考え', 'problem'),
      ev('tool', 'Read a.ts', 'problem'),
      ev('agent', '次の考え', 'problem'),
      ev('tool', 'Bash pnpm test', 'problem'),
    ]);
    expect(r).toEqual({
      stage: 'problem',
      thought: '次の考え',
      action: 'Bash pnpm test',
    });
  });

  it('考えの後に tool が無ければ操作は無い', () => {
    const r = currentActivity([
      ev('agent', '前の考え', 'problem'),
      ev('tool', 'Read a.ts', 'problem'),
      ev('agent', '今の考え', 'problem'),
    ]);
    expect(r?.thought).toBe('今の考え');
    expect(r?.action).toBeUndefined();
  });

  it('入力の配列を書き換えない', () => {
    const input = [ev('agent', 'a', 'problem')];
    const copy = [...input];
    currentActivity(input);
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

  it('# から ###### までを見出しにする', () => {
    expect(
      parseCommentBody('# a\n#### 背景\n##### x\n###### y\n####### z'),
    ).toEqual([
      [
        { kind: 'heading', spans: plain('a') },
        { kind: 'heading', spans: plain('背景') },
        { kind: 'heading', spans: plain('x') },
        { kind: 'heading', spans: plain('y') },
        { kind: 'text', spans: plain('####### z') },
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

it('費用の記録で止まったときは上限の変更を案内しない', () => {
  expect(RUN_STATUS_TEXT.cost_record).toContain('確認');
  expect(RUN_STATUS_TEXT.cost_record).not.toContain('上限');
});

describe('失敗で止まった理由', () => {
  it('今回の最後のエラーだけを段階の名前と一緒に出す。元の文は記録に残す', () => {
    const error = ev('error', '書き込みに失敗\n  [秘匿]', 'spec');
    expect(runResultText('failed', [error])).toBe(
      '仕様で失敗しました。書き込みに失敗 [秘匿]',
    );
    expect(error.text).toBe('書き込みに失敗\n  [秘匿]');
    expect(runResultText('failed', [ev('error', '作業場所を作れません')])).toBe(
      '失敗しました。作業場所を作れません',
    );
  });
  it('失敗を伴わない終了や途中で回復したエラーに理由を付けない', () => {
    expect(runResultText('done', [ev('error', '途中の失敗')])).toBe(
      '完了しました',
    );
    expect(runResultText('failed', [ev('info', '再試行')])).toBe(
      '失敗しました',
    );
    expect(runResultText('failed', [])).toBe('失敗しました');
  });
});

it('フレームが止まっていても最後の描画を失わず、次のフレームも更新できる', () => {
  const frames: FrameRequestCallback[] = [];
  const drawn: string[] = [];
  const queue = recordFrame(
    (id) => drawn.push(id),
    (f) => frames.push(f),
  );
  queue('app#1');
  for (let i = 0; i < 200; i++) queue('app#4');
  expect(frames).toHaveLength(1);
  expect(drawn).toEqual([]);
  frames.shift()!(0);
  expect(drawn).toEqual(['app#4']);
  queue('app#4');
  frames.shift()!(16);
  expect(drawn).toEqual(['app#4', 'app#4']);
});

it('失敗の後の情報や本人の操作エラーで原因を上書きせず、チケットの種類で段階を呼ぶ', () => {
  const events = [
    ev('error', '一時的な失敗'),
    ev('error', '調べられません', 'problem'),
    ev('info', '片付けました'),
    { ...ev('error', '停止の通信失敗'), local: true },
  ];
  expect(runResultText('failed', events, 'investigation')).toBe(
    '調査で失敗しました。調べられません',
  );
  expect(runResultText('failed', events.slice(-1))).toBe('失敗しました');
  expect(runResultText('canceled', events)).toBe('中止しました');
});

it('失敗の案内は実行か操作に失敗して止まったときだけ。再実行と順番待ちでは前回の失敗を出さない', () => {
  const id = 'x';
  const state = { active: [], last: { x: 'failed' } } as const;
  expect(runFailed({ active: [], last: state.last }, id, false)).toBe(true);
  expect(runFailed({ active: [], last: {} }, id, true)).toBe(true);
  expect(runFailed({ active: [], last: {} }, id, false)).toBe(false);
  for (const phase of ['queued', 'running'] as const)
    expect(
      runFailed(
        { active: [{ ticket: id, phase }], last: state.last },
        id,
        true,
      ),
    ).toBe(false);
});

const pane = (scrollTop: number, scrollHeight: number, consult = false) => ({
  body: { scrollTop, scrollHeight, clientHeight: 100 },
  consult,
  redrawRecord() {},
});

it.each([
  [900, 2600],
  [120, 120],
])(
  '非表示中の記録と面の 2 回の差し替えが同じフレームに重なっても位置を引き継ぐ (%i)',
  (top, want) => {
    const frames: FrameRequestCallback[] = [];
    const first = pane(top, 1000);
    const next = pane(0, 1500);
    const last = pane(0, 2000);
    const updates = createPaneUpdates(
      () => last,
      (f) => frames.push(f),
    );
    last.redrawRecord = () => {
      last.body.scrollHeight = 2600;
    };
    updates.redraw('x');
    updates.restore('x', first, next, false);
    updates.restore('x', next, last, false);
    expect(frames).toHaveLength(1);
    frames.shift()!(1);
    expect(last.body.scrollTop).toBe(want);
  },
);

it('相談が出れば末尾から先頭へ、消えれば末尾へ送る', () => {
  const frames: FrameRequestCallback[] = [];
  const next = pane(415, 700, true);
  let current = next;
  const updates = createPaneUpdates(
    () => current,
    (f) => frames.push(f),
  );
  updates.restore('x', undefined, next, true, { following: false, top: 0 });
  frames.shift()!(0);
  expect(next.body.scrollTop).toBe(0);
  current = pane(0, 700);
  updates.restore('x', next, current, false);
  frames.shift()!(1);
  expect(current.body.scrollTop).toBe(700);
});

it.each([
  [false, 410],
  [true, 2100],
] as const)(
  '非表示の間に同じ相談の面を 2 回作り直しても、読んでいた位置か最後を保つ（追従 %s）',
  (following, want) => {
    const frames: FrameRequestCallback[] = [];
    const positions = createConsultPositions();
    const first = positions.forConsult('x', 'x@1');
    first.top = 410;
    first.following = following;
    const old = pane(410, 1000, true);
    const next = pane(0, 1700, true);
    const last = pane(0, 2100, true);
    const updates = createPaneUpdates(
      () => last,
      (f) => frames.push(f),
    );
    updates.restore('x', old, next, false, positions.forConsult('x', 'x@1'));
    updates.redraw('x');
    updates.restore('x', next, last, false, positions.forConsult('x', 'x@1'));
    expect(frames).toHaveLength(1);
    frames.shift()!(0);
    expect(last.body.scrollTop).toBe(want);
    expect(next.body.scrollTop).toBe(0);
    updates.restore('x', last, last, false, positions.forConsult('x', 'x@2'));
    frames.shift()!(1);
    expect(last.body.scrollTop).toBe(0);
  },
);

it('先に出した面で記録の復元と新しい記録が重なっても、1 回の描画後に新しい末尾へ送る', () => {
  const frames: FrameRequestCallback[] = [];
  const records = createRunRecords();
  const drawn: string[][] = [];
  const current = pane(0, 1000);
  const id = 'o/r#1';
  current.redrawRecord = () => {
    drawn.push(records.get(id)!.map((e) => e.text));
    current.body.scrollHeight = 1400;
  };
  const updates = createPaneUpdates(
    () => current,
    (f) => frames.push(f),
  );
  updates.restore(id, undefined, current, true);
  records.restore(id, [ev('agent', '復元')]);
  updates.redraw(id);
  records.append(ev('agent', '新着'));
  updates.redraw(id);
  expect(frames).toHaveLength(1);
  frames.shift()!(0);
  expect(drawn).toEqual([['復元', '新着']]);
  expect(current.body.scrollTop).toBe(1400);
});
