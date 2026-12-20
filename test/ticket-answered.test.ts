import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TwinHome } from '../src/core/home';
import {
  attachAnswered,
  recordConsumed,
  recordStarted,
  recordStopped,
  startedForAnswer,
} from '../src/core/ticket-answered';
import type { Ticket } from '../src/shared/types';

const home = () => {
  const h = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-ans-')));
  h.ensure();
  return h;
};
const ticket = (n: number, needsHuman = true): Ticket =>
  ({ id: `me/app#${n}`, needsHuman }) as Ticket;
const consult = (n: number, commentId: number) => ({
  ticket: `me/app#${n}`,
  commentId,
  reason: 'agent',
});
const posted = (n: number, consultationCommentId: number) => ({
  ticket: `me/app#${n}`,
  pendingId: 'p',
  commentId: 900 + consultationCommentId,
  consultationCommentId,
});

describe('attachAnswered（いまの相談に、答えを投稿済みで、まだ読まれていないか）', () => {
  const run = (
    consultations: unknown[],
    answers: unknown[],
    tickets: Ticket[],
  ) => {
    const h = home();
    for (const c of consultations)
      h.appendJsonl('state/consultations.jsonl', c);
    for (const a of answers) h.appendJsonl('state/answers.jsonl', a);
    return attachAnswered(h, tickets).map((t) => t.answeredConsultation);
  };

  it('いまの相談に、投稿済みの答えがあれば、その相談のコメント id を付ける', () => {
    expect(run([consult(1, 10)], [posted(1, 10)], [ticket(1)])).toEqual([10]);
  });

  it('答えを書く前の途中の記録（commentId なし）だけでは、答えたことにしない', () => {
    const pending = {
      ticket: 'me/app#1',
      pendingId: 'p',
      consultationCommentId: 10,
    };
    expect(run([consult(1, 10)], [pending], [ticket(1)])).toEqual([undefined]);
  });

  it('その後に新しい相談が出ていたら、前の相談への答えは数えない', () => {
    expect(
      run([consult(1, 10), consult(1, 20)], [posted(1, 10)], [ticket(1)]),
    ).toEqual([undefined]);
  });

  it('別のチケットの答えは数えない。返答待ちでないチケットには付けない', () => {
    expect(
      run(
        [consult(1, 10), consult(2, 10)],
        [posted(1, 10)],
        [ticket(1), ticket(2), ticket(1, false)],
      ),
    ).toEqual([10, undefined, undefined]);
  });

  it('形の合わない行は捨てる（落とさない）', () => {
    expect(
      run(
        [{ ticket: 1, commentId: '10' }, consult(1, 10), null],
        [{ ticket: 'me/app#1', commentId: '5', consultationCommentId: 10 }],
        [ticket(1)],
      ),
    ).toEqual([undefined]);
  });

  describe('読まれた答え（consumed）', () => {
    it('実行が読んだ答えは数えない（また返答待ちにされても、古い答えで消えない）', () => {
      const h = home();
      h.appendJsonl('state/consultations.jsonl', consult(1, 10));
      h.appendJsonl('state/answers.jsonl', posted(1, 10));
      recordConsumed(h, 'me/app#1', 10);
      expect(attachAnswered(h, [ticket(1)])[0]?.answeredConsultation).toBe(
        undefined,
      );
    });

    it('読まれたのが別のチケットの答えなら、このチケットの答えは数える', () => {
      const h = home();
      h.appendJsonl('state/consultations.jsonl', consult(1, 10));
      h.appendJsonl('state/consultations.jsonl', consult(1, 20));
      h.appendJsonl('state/answers.jsonl', posted(1, 20));
      recordConsumed(h, 'me/app#2', 20);
      expect(attachAnswered(h, [ticket(1)])[0]?.answeredConsultation).toBe(20);
    });

    it('形の合わない印の行は捨てる（落とさない）', () => {
      const h = home();
      h.appendJsonl('state/consultations.jsonl', consult(1, 10));
      h.appendJsonl('state/answers.jsonl', posted(1, 10));
      h.appendJsonl('state/answer-marks.jsonl', {
        ticket: 'me/app#1',
        kind: 'consumed',
        consultationCommentId: '10',
      });
      h.appendJsonl('state/answer-marks.jsonl', null);
      expect(attachAnswered(h, [ticket(1)])[0]?.answeredConsultation).toBe(10);
    });
  });
});

describe('startedForAnswer（自動で始め直してよい、新しいコードが残した証拠があるか）', () => {
  it('その相談への返答の投稿で書いた started（相談の id つき）が、いちばん新しいときだけ true', () => {
    const h = home();
    expect(startedForAnswer(h, 'me/app#1', 10)).toBe(false);
    recordStarted(h, 'me/app#1', 10);
    expect(startedForAnswer(h, 'me/app#1', 10)).toBe(true);
    expect(startedForAnswer(h, 'me/app#1', 20)).toBe(false);
  });

  it('あとに止めた記録があれば false。止めた相談が別でも、いちばん新しい行が started でなければ false（あとの行が勝つ）', () => {
    const h = home();
    recordStarted(h, 'me/app#1', 10);
    recordStopped(h, 'me/app#1', 99);
    expect(startedForAnswer(h, 'me/app#1', 10)).toBe(false);
    recordStarted(h, 'me/app#1', 10);
    expect(startedForAnswer(h, 'me/app#1', 10)).toBe(true);
  });

  it('本人が手で始めた（相談の id が無い started）あとは、自動で始め直さない', () => {
    const h = home();
    recordStarted(h, 'me/app#1', 10);
    recordStarted(h, 'me/app#1');
    expect(startedForAnswer(h, 'me/app#1', 10)).toBe(false);
  });

  it('読まれた記録（consumed）は、証拠の並びに入らない。別のチケットの記録は見ない', () => {
    const h = home();
    recordStarted(h, 'me/app#1', 10);
    recordConsumed(h, 'me/app#1', 5);
    recordStarted(h, 'me/app#2', 10);
    recordStopped(h, 'me/app#2');
    expect(startedForAnswer(h, 'me/app#1', 10)).toBe(true);
  });
});

describe('recordConsumed（GitHub の最新の相談と、手元の最新の相談が違うとき）', () => {
  it('手元の最新の相談も読んだことにする（そうしないと、手元の相談の答えが「読まれていない」まま残る）', () => {
    const h = home();
    h.appendJsonl('state/consultations.jsonl', consult(1, 10));
    h.appendJsonl('state/answers.jsonl', posted(1, 10));
    // 実行が読んだのは、GitHub の最新の相談（20）への返答
    recordConsumed(h, 'me/app#1', 20);
    expect(attachAnswered(h, [ticket(1)])[0]?.answeredConsultation).toBe(
      undefined,
    );
  });

  it('同じ id なら 1 行だけ。手元に相談の記録が無ければ、渡された id だけ', () => {
    const h = home();
    recordConsumed(h, 'me/app#1', 20);
    h.appendJsonl('state/consultations.jsonl', consult(2, 30));
    recordConsumed(h, 'me/app#2', 30);
    expect(
      h
        .readJsonl<{ ticket: string; kind: string }>('state/answer-marks.jsonl')
        .map((m) => `${m.ticket}:${m.kind}`),
    ).toEqual(['me/app#1:consumed', 'me/app#2:consumed']);
  });
});
