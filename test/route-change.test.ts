import { describe, expect, it } from 'vitest';
import {
  PROPOSAL_CLOSE,
  PROPOSAL_MALFORMED,
  PROPOSAL_OPEN,
  parseAnswer,
  routeConsequences,
  routeRows,
} from '../src/shared/route-change';

const block = (json: string) => `${PROPOSAL_OPEN}\n${json}\n${PROPOSAL_CLOSE}`;
const GOOD =
  '{"repo":"me/app","kind":"bug","stages":["problem","implementation","review","report","done"]}';

describe('parseAnswer（答えの最後の提案ブロック）', () => {
  it('ブロックが無ければ、答えはそのまま。提案も問題も無い', () => {
    expect(parseAnswer('  手順は次のとおりです。 ')).toEqual({
      text: '手順は次のとおりです。',
    });
  });

  it('決まった形のブロックを、本文と提案に分ける', () => {
    expect(
      parseAnswer(`下のボタンを押すと変わります。\n\n${block(GOOD)}\n`),
    ).toEqual({
      text: '下のボタンを押すと変わります。',
      proposal: {
        repo: 'me/app',
        kind: 'bug',
        stages: ['problem', 'implementation', 'review', 'report', 'done'],
      },
    });
  });

  const bad: [string, string][] = [
    ['閉じが無い', `説明\n${PROPOSAL_OPEN}\n${GOOD}`],
    ['開きが無い（閉じだけ）', `説明\n${GOOD}\n${PROPOSAL_CLOSE}`],
    ['JSON が壊れている', `説明\n${block('{"repo":"me/app",')}`],
    ['ブロックのあとに文が続く', `説明\n${block(GOOD)}\n以上です`],
    ['ブロックが 2 つ', `説明\n${block(GOOD)}\n${block(GOOD)}`],
    [
      'JSON が複数行',
      `説明\n${PROPOSAL_OPEN}\n{"repo":"me/app",\n"kind":"bug","stages":["done"]}\n${PROPOSAL_CLOSE}`,
    ],
    [
      '余計なキー',
      `説明\n${block('{"repo":"me/app","kind":"bug","stages":["done"],"merge":{"max_lines":999}}')}`,
    ],
    ['キーが足りない', `説明\n${block('{"repo":"me/app","kind":"bug"}')}`],
    [
      'stages が配列でない',
      `説明\n${block('{"repo":"me/app","kind":"bug","stages":"problem"}')}`,
    ],
    [
      'stages に文字でないもの',
      `説明\n${block('{"repo":"me/app","kind":"bug","stages":["problem",1]}')}`,
    ],
    [
      'stages が空',
      `説明\n${block('{"repo":"me/app","kind":"bug","stages":[]}')}`,
    ],
    ['配列そのもの', `説明\n${block('["problem"]')}`],
    ['コードフェンスで囲んだ', `説明\n\`\`\`\n${block(GOOD)}\n\`\`\``],
  ];
  it.each(bad)('形が違えば提案にしない: %s', (_name, text) => {
    const r = parseAnswer(text);
    expect(r.proposal).toBeUndefined();
    expect(r.problem).toBe(PROPOSAL_MALFORMED);
    // 壊れたブロックを、画面に出す文に残さない
    expect(r.text).not.toContain('TWIN_PROPOSAL');
    expect(r.text.startsWith('説明')).toBe(true);
  });
});

describe('routeRows（今と新しいの 2 行）', () => {
  it('外れるステージは今の行で removed、増えるステージは新しい行で added', () => {
    expect(
      routeRows(
        ['problem', 'implementation', 'review', 'report', 'done'],
        ['problem', 'solutions', 'implementation', 'review', 'done'],
      ),
    ).toEqual({
      before: [
        { stage: 'problem', mark: 'same' },
        { stage: 'implementation', mark: 'same' },
        { stage: 'review', mark: 'same' },
        { stage: 'report', mark: 'removed' },
        { stage: 'done', mark: 'same' },
      ],
      after: [
        { stage: 'problem', mark: 'same' },
        { stage: 'solutions', mark: 'added' },
        { stage: 'implementation', mark: 'same' },
        { stage: 'review', mark: 'same' },
        { stage: 'done', mark: 'same' },
      ],
    });
  });
});

describe('routeConsequences（本体が手順の前後から作る文）', () => {
  it('review を外すと、レビューが無くなること、実装済みのチケットに確認が出ることを言う', () => {
    const lines = routeConsequences(
      ['problem', 'implementation', 'review', 'report', 'done'],
      ['problem', 'report', 'done'],
    );
    expect(lines.join('\n')).toContain('AI レビュー（⑤）をしなくなります');
    expect(lines.join('\n')).toContain('続ける前にあなたへ確認が出ます');
  });

  it('実装が外れる手順では、PR のマージの判断が動かないと言う（実装を含む手順の結果共有の終わりで動くため）', () => {
    const lines = routeConsequences(
      ['implementation', 'review', 'report', 'done'],
      ['report', 'done'],
    ).join('\n');
    expect(lines).toContain('実装（④）をしなくなります');
    expect(lines).toContain('PR のマージの判断');
    // 「マージの前の確認は残ります」とは言わない（マージ自体が起きない）
    expect(lines).not.toContain('マージの前の確認は残ります');
  });

  it('実装が残るのに結果共有を外すと、分身は PR をマージせず確認も出さないと言う', () => {
    const lines = routeConsequences(
      ['implementation', 'review', 'report', 'done'],
      ['implementation', 'review', 'done'],
    ).join('\n');
    expect(lines).toContain('PR をマージせず、確認も出しません');
  });

  it('ステージが増えるときは、それを言う。外れるステージが無ければ、チケットの移動の文は付けない', () => {
    const lines = routeConsequences(
      ['implementation', 'review', 'report', 'done'],
      ['problem', 'implementation', 'review', 'report', 'done'],
    );
    expect(lines).toEqual(['課題の深掘り（①）が入ります。']);
  });

  it('外れるステージがあれば、そこにいるチケットは次のステージへ進むと言う', () => {
    const lines = routeConsequences(
      ['problem', 'implementation', 'review', 'report', 'done'],
      ['implementation', 'review', 'report', 'done'],
    );
    expect(lines.at(-1)).toContain('手順の次のステージへ進みます');
  });
});
