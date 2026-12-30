import { describe, expect, it } from 'vitest';
import {
  PROPOSAL_CLOSE,
  PROPOSAL_MALFORMED,
  PROPOSAL_OPEN,
  commitTargetLine,
  neutralizeProposalMarks,
  parseAnswer,
  routeConsequences,
  routeRows,
} from '../src/shared/route-change';
import { STAGES } from '../src/core/domain';
import type { Autonomy, Stage } from '../src/shared/types';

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
    ['JSON が壊れている', `説明\n${block('{"repo":"me/app",')}`],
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
  ];
  it.each(bad)(
    '答えの最後のブロックの形が違えば提案にしない: %s',
    (_name, text) => {
      const r = parseAnswer(text);
      expect(r.proposal).toBeUndefined();
      expect(r.problem).toBe(PROPOSAL_MALFORMED);
      // 壊れたブロックを、画面に出す文に残さない
      expect(r.text).not.toContain('TWIN_PROPOSAL');
      expect(r.text.startsWith('説明')).toBe(true);
    },
  );

  // 最後のブロックではないものは、提案として読まず、文はそのまま残す（引用された記号で、後ろが消えない）
  const notFinal: [string, string][] = [
    ['閉じが無い', `説明\n${PROPOSAL_OPEN}\n${GOOD}`],
    ['ブロックのあとに文が続く', `説明\n${block(GOOD)}\n以上です`],
    ['コードフェンスで囲んだ', `説明\n\`\`\`\n${block(GOOD)}\n\`\`\``],
    [
      'チケットの文の引用が途中にある',
      `#3 の本文には「${PROPOSAL_OPEN} ... ${PROPOSAL_CLOSE}」と書かれています。\n\nこの先の説明も大事です。`,
    ],
    ['開きだけを引用した', `本文に ${PROPOSAL_OPEN} とあります。\nつづき。`],
  ];
  it.each(notFinal)(
    '最後のブロックでなければ、本文はそのまま・提案も問題も無い: %s',
    (_name, text) => {
      expect(parseAnswer(text)).toEqual({ text: text.trim() });
    },
  );

  // 最後が閉じの記号でも、記号の組が 1 つでなければ、どれが提案か決められないので、提案にせず本文はそのまま残す
  const ambiguous: [string, string][] = [
    ['開きが無い（閉じだけ）', `説明\n${GOOD}\n${PROPOSAL_CLOSE}`],
    ['ブロックが 2 つ', `説明\n${block(GOOD)}\n${block(GOOD)}`],
    [
      '途中で引用した記号のあとに、本物のブロック',
      `引用: ${PROPOSAL_OPEN} x ${PROPOSAL_CLOSE}\n${block(GOOD)}`,
    ],
  ];
  it.each(ambiguous)(
    '記号の組が 1 つでなければ提案にしない（本文は残す）: %s',
    (_name, text) => {
      expect(parseAnswer(text)).toEqual({
        text: text.trim(),
        problem: PROPOSAL_MALFORMED,
      });
    },
  );
});

describe('neutralizeProposalMarks', () => {
  it('提案の記号を、どう並べても生きた記号にしない', () => {
    for (const evil of [
      PROPOSAL_OPEN,
      PROPOSAL_CLOSE,
      `<<<${PROPOSAL_OPEN}`,
      'TWIN_TWIN_PROPOSALPROPOSAL',
      `${block(GOOD)}`,
    ]) {
      const out = neutralizeProposalMarks(`前 ${evil} 後`);
      expect(out).not.toContain('TWIN_PROPOSAL');
      expect(parseAnswer(out).proposal).toBeUndefined();
    }
    expect(neutralizeProposalMarks('ふつうの文')).toBe('ふつうの文');
  });
});

describe('commitTargetLine', () => {
  it('どこに書くかを、repo とベースブランチの名前で言う', () => {
    expect(commitTargetLine({ repo: 'me/app', baseBranch: 'develop' })).toBe(
      'me/app の develop に直接コミットします',
    );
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
  it('どの段階を外しても足しても、文に円数字を出さない', () => {
    for (const stage of STAGES.filter((s) => s !== 'done')) {
      const without = STAGES.filter((s) => s !== stage);
      const text = [
        ...routeConsequences(STAGES, without, 'supervised'),
        ...routeConsequences(without, STAGES, 'supervised'),
      ].join('\n');
      expect(text).not.toMatch(/[①-⑳]/);
    }
  });

  it('どの段階を外しても足しても、文に undefined が入らない（仕様を含む）', () => {
    for (const stage of STAGES.filter((s) => s !== 'done')) {
      const without = STAGES.filter((s) => s !== stage);
      expect(
        routeConsequences(STAGES, without, 'supervised').join('\n'),
      ).not.toContain('undefined');
      expect(
        routeConsequences(without, STAGES, 'supervised').join('\n'),
      ).not.toContain('undefined');
    }
  });

  it('仕様を外す・足すと、その段階の文が出る', () => {
    const withoutSpec = STAGES.filter((s) => s !== 'spec');
    expect(
      routeConsequences(STAGES, withoutSpec, 'supervised').join('\n'),
    ).toContain('仕様');
    expect(
      routeConsequences(withoutSpec, STAGES, 'supervised').join('\n'),
    ).toContain('仕様');
  });

  const FULL: Stage[] = [
    'problem',
    'implementation',
    'review',
    'report',
    'done',
  ];
  const text = (before: Stage[], after: Stage[], a: Autonomy = 'supervised') =>
    routeConsequences(before, after, a).join('\n');

  it('review を外すと、レビューが無くなること、実装・レビューにいるチケットに確認が出ることを言う', () => {
    const t = text(FULL, ['problem', 'report', 'done']);
    expect(t).toContain('実装の AI レビューをしなくなります');
    expect(t).toContain(
      '実装またはレビューの段階にいるチケットは、手順にレビューが無いので、続ける前にあなたへ確認が出ます',
    );
  });

  it('review を外しても結果共有が残るなら、結果共有のチケットは確認なしで完了し、PR はマージされず開いたままと言う', () => {
    const t = text(FULL, ['problem', 'report', 'done']);
    expect(t).toContain(
      '結果共有の段階にいるチケットは、確認なしでそのまま結果共有を終えて完了します（PR はマージされず、開いたままです）',
    );
  });

  it('review も結果共有も外すなら、結果共有のチケットは、実装済みの記録があるときだけ確認が出ると言う', () => {
    const t = text(FULL, ['problem', 'done']);
    expect(t).toContain(
      '結果共有の段階にいるチケットは、実装済みの記録があれば確認が出て、無ければ完了へ進みます',
    );
    expect(t).not.toContain('確認なしで');
  });

  it('実装が無かった手順から review を外すときは、PR の文を付けない', () => {
    const t = text(
      ['problem', 'review', 'report', 'done'],
      ['problem', 'report', 'done'],
    );
    expect(t).toContain('確認なしでそのまま結果共有を終えて完了します。');
    expect(t).not.toContain('PR');
  });

  it('実装が外れる手順では、PR のマージの判断が動かないと言う（実装と結果共有がそろう手順でだけ動くため）', () => {
    const t = text(
      ['implementation', 'review', 'report', 'done'],
      ['report', 'done'],
    );
    expect(t).toContain('実装をしなくなります');
    expect(t).toContain('PR のマージの判断');
    expect(t).not.toContain('マージの前の確認は残ります');
  });

  it('結果共有が元から無い手順から実装が外れても、マージの判断が止まるとは言わない（元から動いていない）', () => {
    const t = text(['implementation', 'review', 'done'], ['problem', 'done']);
    expect(t).toContain(
      '実装をしなくなります。コードを書く段階が無くなります。',
    );
    expect(t).not.toContain('マージの判断');
  });

  it('実装が残るのに結果共有を外すと、分身は PR をマージせず確認も出さず、PR は開いたままと言う', () => {
    const t = text(
      ['implementation', 'review', 'report', 'done'],
      ['implementation', 'review', 'done'],
    );
    expect(t).toContain(
      'PR をマージせず、確認も出しません（PR は開いたままです）',
    );
  });

  describe('実装と結果共有がそろい、PR のマージの判断が新しく動くとき', () => {
    const before: Stage[] = ['problem', 'report', 'done'];
    const after: Stage[] = [
      'problem',
      'implementation',
      'review',
      'report',
      'done',
    ];

    it('supervised と assist では、必ずマージの前に確認が出ると言う（分身は自分でマージしない）', () => {
      for (const a of ['supervised', 'assist'] as const) {
        const t = text(before, after, a);
        expect(t).toContain(
          'PR のマージの判断（結果共有の終わりに行う）が動くようになります',
        );
        expect(t).toContain(
          `いまの任せ方は ${a} なので、分身は自分ではマージせず、必ずマージの前にあなたへ確認が出ます`,
        );
        expect(t).not.toContain('分身が自分で PR をマージします');
      }
    });

    it('dark では、AI レビュアーの判断・変更の大きさ・確かめる手段しだいで、自分でマージするか確認が出る、と言う', () => {
      const t = text(before, after, 'dark');
      expect(t).toContain('いまの任せ方は dark なので');
      expect(t).toContain(
        '分身が自分で PR をマージします。そうでなければ、マージの前にあなたへ確認が出ます',
      );
      expect(t).not.toContain('必ずマージの前に');
    });

    it('実装だけが増える、結果共有だけが増える、のどちらでも、そろった時点で言う', () => {
      expect(
        text(
          ['report', 'done'],
          ['implementation', 'review', 'report', 'done'],
        ),
      ).toContain('マージの判断');
      expect(
        text(
          ['implementation', 'review', 'done'],
          ['implementation', 'review', 'report', 'done'],
        ),
      ).toContain('マージの判断');
    });

    it('元からそろっていた手順や、そろわない手順では、言わない', () => {
      expect(
        text(FULL, ['implementation', 'review', 'report', 'done']),
      ).not.toContain('動くようになります');
      expect(
        text(['report', 'done'], ['problem', 'report', 'done']),
      ).not.toContain('動くようになります');
    });
  });

  it('ステージが増えるだけなら、それを言うだけ。外れるステージが無ければ、チケットの移動の文は付けない', () => {
    expect(
      routeConsequences(
        ['implementation', 'review', 'report', 'done'],
        FULL,
        'supervised',
      ),
    ).toEqual(['課題の深掘りが入ります。']);
  });

  it('外れるステージがあれば、そこにいるチケットは次のステージへ進むと言う', () => {
    const lines = routeConsequences(
      FULL,
      ['implementation', 'review', 'report', 'done'],
      'supervised',
    );
    expect(lines.at(-1)).toContain('手順の次の段階へ進みます');
  });
});
