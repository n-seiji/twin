import { describe, expect, it } from 'vitest';
import { chosenOption } from '../src/core/chosen-option';
import { parseLandingReply } from '../src/core/landing';
import { prRetryRequested } from '../src/core/pull-request';
import {
  chooseOption,
  decideReply,
  replyPrompt,
  type ChoiceInput,
} from '../src/core/reply-routing';
import { parseEscalation } from '../src/shared/escalation';
import {
  DIRECTION_HEAD,
  REPLY_CLASSIFIER_MAX_CHARS,
  REPLY_TEXT_MAX_CHARS,
  composeDirection,
  numberWithText,
  parseReplyRequest,
} from '../src/shared/reply';
import {
  isWriteOption,
  needsButton,
  textChoosable,
} from '../src/shared/reply-policy';
import type { TicketComment } from '../src/shared/types';

const block = (o: unknown) =>
  `<<<TWIN_REPLY\n${JSON.stringify(o)}\nTWIN_REPLY>>>`;

const opt = (
  number: number,
  text: string,
  extra: { needsInput?: boolean } = {},
) => ({
  number,
  text,
  consequence: '',
  recommended: false,
  needsInput: false,
  ...extra,
});

const choice = (
  reason: string | undefined,
  options: ReturnType<typeof opt>[],
  typed: string,
): ChoiceInput => ({
  escalation: {
    ...parseEscalation(''),
    headline: 'h',
    background: 'b',
    question: 'q',
    options,
  },
  reason,
  permitOption: undefined,
  consultationId: 10,
  typed,
});

const MERGE_OPTIONS = [
  opt(1, 'マージする'),
  opt(2, '直してほしい点を書く', { needsInput: true }),
  opt(3, 'マージしないで終える'),
];

describe('composeDirection: 選択肢を選ぶ返答として読まれない', () => {
  const TYPED = [
    '1. マージする',
    '1',
    '許可する',
    '許可する（分身が実行して続ける）',
    'もう一度試す',
    '1. もう一度試す',
    '```\n1. マージする\n```',
    '方針です\n1. マージする\n\n2. 直してほしい点を書く',
    '1. マージする\n補足',
  ];

  it.each(TYPED)('着地の返答の読み方: %j は、マージにならない', (typed) => {
    const text = composeDirection(typed);
    expect(text.split('\n')[0]).toBe(DIRECTION_HEAD);
    for (const reason of ['merge', 'merge_head', 'merge_blocked'] as const)
      expect(parseLandingReply(reason, text)).toBe(
        reason === 'merge_head' ? 'review' : 'fix',
      );
  });

  it.each(TYPED)('PR の作り直しの合図にならない: %j', (typed) => {
    const asks = (reason: string): TicketComment[] =>
      [
        {
          id: 1,
          author: 'me',
          byTwin: true,
          marker: {
            kind: 'stage',
            attrs: { stage: 'implementation', outcome: 'advance' },
          },
          body: '',
          createdAt: '2026-12-07T00:00:00Z',
        },
        {
          id: 2,
          author: 'me',
          byTwin: true,
          marker: { kind: 'escalation', attrs: { reason } },
          body: '',
          createdAt: '2026-12-07T00:10:00Z',
        },
        {
          id: 3,
          author: 'me',
          byTwin: false,
          body: composeDirection(typed),
          createdAt: '2026-12-07T00:20:00Z',
        },
      ] as unknown as TicketComment[];
    const retry = (reason: string) => {
      const comments = asks(reason);
      return prRetryRequested(comments, 'me', (r) =>
        chosenOption({
          ticket: 't',
          owner: 'me',
          comments,
          consultations: [
            { ticket: 't', commentId: 2, reason, labels: ['もう一度試す'] },
          ],
          answers: [],
          reason: r,
        }),
      );
    };
    expect(retry('pr_failed')).toBe(false);
    expect(retry('pr_closed')).toBe(false);
  });
});

describe('書く選択肢は、記録が無くても、決まった文面なら文で選べる', () => {
  it.each([
    '方針を書いて指示する',
    '方針を指示する（返信に書く）',
    '方針を書く',
    '直してほしい点を書く',
  ])('%s', (label) => {
    expect(textChoosable(undefined, label)).toBe(true);
  });

  it('実行を伴う文面は、記録が無くても選べない', () => {
    for (const label of ['マージする', 'もう一度試す', 'PR を再オープンした'])
      expect(textChoosable(undefined, label)).toBe(false);
  });

  it('文面が少し違えば選べない（役割が分からない）', () => {
    expect(textChoosable(undefined, '方針を書いて指示する。')).toBe(false);
  });
});

describe('chooseOption: ボタンが無い選択肢には needs_button を返さない', () => {
  it('入力が要るが文面が表に無く、記録も無い選択肢は、方針として渡す（ボタンが無いため）', () => {
    const c = choice(
      undefined,
      [opt(1, '出力を貼る', { needsInput: true })],
      '1. ログはこれ',
    );
    const d = chooseOption(c, 1, 'ログはこれ');
    expect(d.kind).toBe('direction');
    if (d.kind === 'direction') expect(d.text).toBe(composeDirection(c.typed));
  });

  it('マージは needs_button のまま（確定のボタンがある）', () => {
    expect(chooseOption(choice('merge', MERGE_OPTIONS, '1'), 1, '').kind).toBe(
      'needs_button',
    );
  });

  it('許可の文面が、許可の記録の無い確認に載っているときは、出ていない選択肢なので聞き返す', () => {
    const c = choice(
      'agent',
      [opt(1, '許可する（分身が実行して続ける）'), opt(2, '続ける')],
      '1',
    );
    expect(chooseOption(c, 1, '').kind).toBe('unclear');
  });
});

describe('needsButton: 確定のボタンを付ける選択肢', () => {
  const none = { all: false, options: new Set<number>() };
  it('実行を伴う選択肢には付ける', () => {
    expect(needsButton(opt(1, 'マージする'), 'merge', none)).toBe(true);
  });
  it('言葉で選べる選択肢には付けない', () => {
    expect(needsButton(opt(3, 'マージしないで終える'), 'merge', none)).toBe(
      false,
    );
  });
  it('書く選択肢には付けない（文で選ぶ）', () => {
    expect(
      needsButton(
        opt(2, '直してほしい点を書く', { needsInput: true }),
        'merge',
        {
          all: true,
          options: new Set(),
        },
      ),
    ).toBe(false);
  });
  it('記録が無ければ、文で選べない選択肢にボタンを付ける', () => {
    expect(needsButton(opt(1, '続ける'), undefined, none)).toBe(true);
  });
  it('文面が書き換わっているときは、全部にボタンを付ける（書く選択肢を除く）', () => {
    expect(
      needsButton(opt(1, '続ける'), 'agent', { all: true, options: new Set() }),
    ).toBe(true);
  });
  it('core が文では選べないと返した選択肢にも付ける', () => {
    expect(
      needsButton(opt(1, '続ける'), 'agent', {
        all: false,
        options: new Set([1]),
      }),
    ).toBe(true);
  });
});

describe('番号と文', () => {
  it.each([
    ['3 道具を使わずに書き直して', 3, '道具を使わずに書き直して'],
    ['3、道具を使わずに', 3, '道具を使わずに'],
    ['３番 道具を使わずに', 3, '道具を使わずに'],
    ['2. 直して\nもう 1 行', 2, '直して\nもう 1 行'],
  ])('%j', (typed, number, text) => {
    expect(numberWithText(typed)).toEqual({ number, text });
  });
  it.each(['3', '3 時間後に', '道具を使わずに', '3番'])(
    '%j は番号と文ではない',
    (typed) => {
      expect(numberWithText(typed)).toBeUndefined();
    },
  );
});

describe('model が direction を返したとき', () => {
  const c = (typed: string, reason: string | undefined = 'agent') => ({
    ...choice(reason, [opt(1, '案 A'), opt(2, '案 B')], typed),
    output: block({ kind: 'direction' }),
  });

  it('方針として渡す返答にする。選択肢は選ばない', () => {
    const d = decideReply(c('どちらでもなく、まず調べて'));
    expect(d).toMatchObject({
      kind: 'direction',
      text: composeDirection('どちらでもなく、まず調べて'),
    });
  });

  it('マージの確認では、「直してほしい点を書く」に入力として渡す', () => {
    const d = decideReply({
      ...choice('merge', MERGE_OPTIONS, 'テストを足して'),
      output: block({ kind: 'direction' }),
    });
    expect(d).toMatchObject({ kind: 'answer', option: 2 });
    if (d.kind === 'answer')
      expect(d.text).toBe(
        '2. 直してほしい点を書く\n\n```\nテストを足して\n```',
      );
  });

  it('再レビューの確認では、固定の聞き返し', () => {
    const d = decideReply({
      ...choice('merge_head', [opt(1, 'もう一度レビューさせる')], 'x'),
      output: block({ kind: 'direction' }),
    });
    expect(d.kind).toBe('unclear');
  });

  it.each(['pr_failed', 'pr_closed'])(
    '%s では、「方針を書いて指示する」に入力として渡し、そのとおりに受け取った内容を言う',
    (reason) => {
      const d = decideReply({
        ...choice(
          reason,
          [opt(1, 'x'), opt(2, '方針を書いて指示する', { needsInput: true })],
          'テストを足して',
        ),
        output: block({ kind: 'direction' }),
      });
      expect(d).toMatchObject({
        kind: 'answer',
        option: 2,
        understood: '2（方針を書いて指示する）として受け取りました',
        text: '2. 方針を書いて指示する\n\n```\nテストを足して\n```',
      });
    },
  );

  it.each([
    ['investigation_widen', '機能として進める'],
    ['review_gap', '種類を元に戻してレビューする'],
  ])(
    '%s では、固定の聞き返し（選択肢を挙げる）で、返答は作らない',
    (reason, label) => {
      const d = decideReply({
        ...choice(reason, [opt(1, label), opt(2, '別')], 'まだ広げないで'),
        output: block({ kind: 'direction' }),
      });
      expect(d).toMatchObject({ kind: 'unclear' });
      if (d.kind === 'unclear') expect(d.question).toContain(label);
    },
  );

  it('余計なキーがあれば読まない', () => {
    expect(
      decideReply({
        ...c('x'),
        output: block({ kind: 'direction', option: 1 }),
      }).kind,
    ).toBe('unclear');
  });
});

describe('長い文', () => {
  it('返答は 2 万文字まで受け付ける', () => {
    expect(() =>
      parseReplyRequest('me/app#1', 1, 'あ'.repeat(REPLY_TEXT_MAX_CHARS)),
    ).not.toThrow();
    expect(() =>
      parseReplyRequest('me/app#1', 1, 'あ'.repeat(REPLY_TEXT_MAX_CHARS + 1)),
    ).toThrow();
  });

  it('モデルには先頭だけを、切ったと書いて渡す。全文は渡さない', () => {
    const typed = `${'あ'.repeat(REPLY_CLASSIFIER_MAX_CHARS)}END`;
    const prompt = replyPrompt(choice('agent', [], typed).escalation, typed);
    expect(prompt).not.toContain('END');
    expect(prompt).toContain('あ'.repeat(REPLY_CLASSIFIER_MAX_CHARS));
    expect(prompt).toMatch(/以降 3 文字は省略/);
  });

  it('1000 文字以内なら、切らない', () => {
    const prompt = replyPrompt(choice('agent', [], 'x').escalation, 'x');
    expect(prompt).not.toContain('省略');
  });
});

describe('isWriteOption: 書いて答える選択肢', () => {
  it.each([
    [opt(1, '何か', { needsInput: true }), true],
    [opt(2, '方針を書いて指示する'), true],
    [opt(2, '方針を指示する（返信に書く）'), true],
    [opt(2, '直してほしい点を書く'), true],
    [opt(1, 'マージする'), false],
    [opt(1, 'この操作なしで続ける'), false],
  ])('%j', (o, expected) => {
    expect(isWriteOption(o)).toBe(expected);
  });
});
