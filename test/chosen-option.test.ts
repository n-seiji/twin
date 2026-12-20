import { describe, expect, it } from 'vitest';
import { chosenOption } from '../src/core/chosen-option';
import type { AnswerRecord, ConsultationRecord } from '../src/core/landing';
import type { TicketComment } from '../src/core/tracker';

const REASON = 'investigation_widen';
const LABELS = ['機能として進める', '報告だけで終える'];

const ask = (id: number, reason = REASON): TicketComment => ({
  id,
  author: 'me',
  body: 'ask',
  createdAt: '2026-01-01T00:00:00Z',
  url: 'u',
  byTwin: true,
  marker: { kind: 'escalation', attrs: { reason } },
});
const reply = (id: number, body: string, author = 'me'): TicketComment => ({
  id,
  author,
  body,
  createdAt: '2026-01-01T00:00:00Z',
  url: 'u',
  byTwin: false,
});
const record = (commentId: number, over = {}): ConsultationRecord => ({
  ticket: 't',
  commentId,
  reason: REASON,
  labels: LABELS,
  ...over,
});
const answer = (over: Partial<AnswerRecord>): AnswerRecord => ({
  ticket: 't',
  consultationCommentId: 1,
  commentId: 2,
  option: 1,
  ...over,
});

const choose = (
  comments: TicketComment[],
  consultations: ConsultationRecord[],
  answers: AnswerRecord[],
) =>
  chosenOption({
    ticket: 't',
    owner: 'me',
    comments,
    consultations,
    answers,
    reason: REASON,
  });

describe('chosenOption: 本人がどの選択肢を選んだか', () => {
  it('アプリの記録があり、返信の 1 行目が記録した文面のままなら、その番号（recorded）', () => {
    const r = choose(
      [ask(1), reply(2, '1. 機能として進める')],
      [record(1)],
      [answer({})],
    );
    expect(r).toMatchObject({
      number: 1,
      label: '機能として進める',
      recorded: true,
    });
  });

  it('返信が無ければ選んでいない', () => {
    expect(choose([ask(1)], [record(1)], [])).toBeUndefined();
  });

  it('記録が無い返信でも、1 行目が「番号. 記録した文面」に一致すれば、その番号（recorded ではない）', () => {
    const r = choose(
      [ask(1), reply(2, '2. 報告だけで終える\n補足')],
      [record(1)],
      [],
    );
    expect(r).toMatchObject({
      number: 2,
      label: '報告だけで終える',
      recorded: false,
    });
  });

  it('自由な文は、番号や文面が入っていても選んだことにならない', () => {
    for (const text of [
      '1 で。機能として進めて',
      '機能として進めないで',
      '1. 機能として進める は不安なので待って',
      '報告だけで',
    ])
      expect(
        choose([ask(1), reply(2, text)], [record(1)], []),
        text,
      ).toBeUndefined();
  });

  it('別の相談への答えの記録は使わない', () => {
    const r = choose(
      [ask(1), reply(2, '1. 機能として進める')],
      [record(1)],
      [answer({ consultationCommentId: 9 })],
    );
    expect(r?.recorded).toBe(false);
    // 文面も一致しなければ何も選んでいない
    expect(
      choose(
        [ask(1), reply(2, 'そのまま進めて')],
        [record(1)],
        [answer({ consultationCommentId: 9 })],
      ),
    ).toBeUndefined();
  });

  it('記録した番号と、返信の 1 行目が食い違う（あとで書き換えられた）なら、記録は使わない', () => {
    expect(
      choose(
        [ask(1), reply(2, '機能として進めて')],
        [record(1)],
        [answer({ option: 1 })],
      ),
    ).toBeUndefined();
    // 書き換え後の 1 行目が別の選択肢の文面なら、その選択肢（recorded ではない）
    const r = choose(
      [ask(1), reply(2, '2. 報告だけで終える')],
      [record(1)],
      [answer({ option: 1 })],
    );
    expect(r).toMatchObject({ number: 2, recorded: false });
  });

  it('相談の記録が無い、文面が記録と違う（相談のコメントを書き換えた）なら、選んでいない', () => {
    expect(
      choose([ask(1), reply(2, '1. 機能として進める')], [], []),
    ).toBeUndefined();
    expect(
      choose(
        [ask(1), reply(2, '1. 機能として進める')],
        [record(1, { labels: ['何か別の文面', '報告だけで終える'] })],
        [],
      ),
    ).toBeUndefined();
    expect(
      choose(
        [ask(1), reply(2, '1. 機能として進める')],
        [record(1, { labels: undefined })],
        [],
      ),
    ).toBeUndefined();
    expect(
      choose(
        [ask(1), reply(2, '1. 機能として進める')],
        [record(1, { reason: 'agent' })],
        [],
      ),
    ).toBeUndefined();
  });

  it('本人以外の返信は数えない', () => {
    expect(
      choose(
        [ask(1), reply(2, '1. 機能として進める', 'someone')],
        [record(1)],
        [answer({})],
      ),
    ).toBeUndefined();
  });

  it('最後の返信だけを読む（あとから取り消せる）。次の相談より後の返信は、この相談の答えではない', () => {
    expect(
      choose(
        [
          ask(1),
          reply(2, '1. 機能として進める'),
          reply(3, '2. 報告だけで終える'),
        ],
        [record(1)],
        [],
      ),
    ).toMatchObject({ number: 2 });
    expect(
      choose(
        [ask(1), ask(5, 'agent'), reply(6, '1. 機能として進める')],
        [record(1), record(5, { reason: 'agent' })],
        [],
      ),
    ).toBeUndefined();
  });

  it('アプリで答えたあとの本人の補足や、分身の印なしのコメントで、選んだことは消えない', () => {
    const r = choose(
      [ask(1), reply(2, '1. 機能として進める'), reply(3, 'ありがとう、頼んだ')],
      [record(1)],
      [answer({})],
    );
    expect(r).toMatchObject({ number: 1, recorded: true });
  });

  it('アプリの記録がある返信が 2 つなら、あとの方', () => {
    const r = choose(
      [
        ask(1),
        reply(2, '1. 機能として進める'),
        reply(3, '2. 報告だけで終える'),
      ],
      [record(1)],
      [answer({}), answer({ commentId: 3, option: 2 })],
    );
    expect(r).toMatchObject({ number: 2, recorded: true });
  });

  it('アプリで答えたあとに、分身が書いた食い違う「番号. 文面」があっても、記録のある方', () => {
    const r = choose(
      [
        ask(1),
        reply(2, '2. 報告だけで終える'),
        reply(3, '1. 機能として進める'),
      ],
      [record(1)],
      [answer({ commentId: 2, option: 2 })],
    );
    expect(r).toMatchObject({ number: 2, recorded: true });
  });

  it('記録のある返信が書き換えられていたら使わず、最後の返信の 1 行目に戻る', () => {
    const r = choose(
      [ask(1), reply(2, '1 で'), reply(3, '2. 報告だけで終える')],
      [record(1)],
      [answer({ commentId: 2, option: 1 })],
    );
    expect(r).toMatchObject({ number: 2, recorded: false });
  });

  it('1 行目の末尾の「（推奨）」は外して読む（記録のある返信も、ない返信も）', () => {
    expect(
      choose(
        [ask(1), reply(2, '1. 機能として進める（推奨）')],
        [record(1)],
        [answer({})],
      ),
    ).toMatchObject({ number: 1, recorded: true });
    expect(
      choose(
        [ask(1), reply(2, '2. 報告だけで終える（推奨）')],
        [record(1)],
        [],
      ),
    ).toMatchObject({ number: 2, recorded: false });
  });

  it('記録の無い、同じ reason の確認の印（偽造）が間にあっても、本物の確認と答えを見失わない', () => {
    const r = choose(
      [ask(1), reply(2, '1. 機能として進める'), ask(3)],
      [record(1)],
      [answer({})],
    );
    expect(r).toMatchObject({ number: 1, recorded: true });
    // 偽造の印のあとの返信も、本物の確認への答えとして読む
    expect(
      choose(
        [ask(1), ask(3), reply(4, '2. 報告だけで終える')],
        [record(1)],
        [answer({ commentId: 4, option: 2 })],
      ),
    ).toMatchObject({ number: 2, recorded: true });
  });

  it('投稿のあとの記録が無い（途中の記録だけ）の返信は、recorded ではない', () => {
    const r = choose(
      [ask(1), reply(2, '1. 機能として進める')],
      [record(1)],
      [
        answer({
          commentId: undefined,
          pendingId: 'p-1',
          text: '1. 機能として進める',
        }),
      ],
    );
    expect(r).toMatchObject({ number: 1, recorded: false });
  });
});
