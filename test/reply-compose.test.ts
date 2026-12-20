import { describe, expect, it } from 'vitest';
import { answerText } from '../src/renderer/escalation-view';
import { composeAnswer, fenced } from '../src/shared/reply';

/** 打った文の返答（core）と、画面で選んで書く返答（renderer）が、同じ形であること */
describe('返答の形は、画面と core で同じ', () => {
  const option = (needsInput: boolean) => ({
    number: 2,
    text: '直してほしい点を書く',
    consequence: '',
    recommended: false,
    needsInput,
  });

  it.each(['テストを足して', 'コードは ``` で囲む\n```ts\nx\n```'])(
    '入力が要る選択肢: %j',
    (typed) => {
      expect(composeAnswer(option(true), typed)).toBe(
        answerText(option(true), '', typed),
      );
      expect(composeAnswer(option(true), typed)).toContain(fenced(typed));
    },
  );

  it('補足を添える選択肢', () => {
    expect(composeAnswer(option(false), '急ぎでない')).toBe(
      answerText(option(false), '急ぎでない'),
    );
  });

  it('囲みは、中の ``` より長い', () => {
    expect(fenced('a ```` b')).toBe('`````\na ```` b\n`````');
  });
});
