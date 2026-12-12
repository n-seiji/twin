import { describe, expect, it } from 'vitest';
import {
  CHAT_HISTORY_MAX_TURNS,
  CHAT_QUESTION_MAX_CHARS,
  CHAT_TURN_MAX_CHARS,
  mentionedTickets,
  parseChatRequest,
  splitTicketRefs,
} from '../src/shared/chat';
import { ticket } from './chat-fixtures';

describe('parseChatRequest（RPC の境界の検証）', () => {
  it('質問の前後の空白を除き、履歴は role と text だけにして通す', () => {
    expect(
      parseChatRequest('  #12 はなぜ止まった？ ', [
        { role: 'user', text: 'a', extra: 'x' },
        { role: 'assistant', text: 'b' },
      ]),
    ).toEqual({
      question: '#12 はなぜ止まった？',
      history: [
        { role: 'user', text: 'a' },
        { role: 'assistant', text: 'b' },
      ],
    });
  });

  it('履歴が無ければ空として扱う', () => {
    expect(parseChatRequest('いま何してる？', undefined).history).toEqual([]);
  });

  it.each([undefined, null, 12, {}, '', '   '])(
    '質問が文字列でない、または空なら断る: %j',
    (q) => {
      expect(() => parseChatRequest(q, [])).toThrow('質問を入力');
    },
  );

  it('長すぎる質問は切らずに断る', () => {
    expect(() =>
      parseChatRequest('あ'.repeat(CHAT_QUESTION_MAX_CHARS + 1), []),
    ).toThrow('文字まで');
    expect(
      parseChatRequest('あ'.repeat(CHAT_QUESTION_MAX_CHARS), []).question,
    ).toHaveLength(CHAT_QUESTION_MAX_CHARS);
  });

  it('履歴は、件数が多すぎる・形が違う・role が違う・1 件が長すぎるときに断る', () => {
    const turn = { role: 'user', text: 'a' };
    expect(() =>
      parseChatRequest(
        'q',
        Array.from({ length: CHAT_HISTORY_MAX_TURNS + 1 }, () => turn),
      ),
    ).toThrow('件まで');
    expect(() => parseChatRequest('q', 'x')).toThrow('履歴');
    expect(() => parseChatRequest('q', [null])).toThrow('履歴');
    expect(() =>
      parseChatRequest('q', [{ role: 'system', text: 'a' }]),
    ).toThrow('履歴');
    expect(() => parseChatRequest('q', [{ role: 'user', text: 1 }])).toThrow(
      '履歴',
    );
    expect(() =>
      parseChatRequest('q', [
        { role: 'user', text: 'a'.repeat(CHAT_TURN_MAX_CHARS + 1) },
      ]),
    ).toThrow('文字まで');
  });
});

const known = [
  ticket({ id: 'me/app#12', repo: 'me/app', number: 12 }),
  ticket({ id: 'me/web#3', repo: 'me/web', number: 3 }),
  ticket({ id: 'me/app#3', repo: 'me/app', number: 3 }),
];

describe('splitTicketRefs（答えの中の #n を、知っているチケットだけに当てる）', () => {
  it('知っているチケットの #n を参照にし、前後の文字は残す', () => {
    expect(splitTicketRefs('#12 は止まっています。', known)).toEqual([
      { ref: '#12', id: 'me/app#12' },
      { text: ' は止まっています。' },
    ]);
  });

  it('知らない番号は、文字のままにする', () => {
    expect(splitTicketRefs('#99 は知りません', known)).toEqual([
      { text: '#99 は知りません' },
    ]);
  });

  it('owner/repo#n は、その repo のチケットに当てる', () => {
    expect(splitTicketRefs('me/web#3 と me/app#3', known)).toEqual([
      { ref: 'me/web#3', id: 'me/web#3' },
      { text: ' と ' },
      { ref: 'me/app#3', id: 'me/app#3' },
    ]);
  });

  it('同じ番号が複数の repo にあるとき、#3 だけではどれか分からないので文字のまま', () => {
    expect(splitTicketRefs('#3 を見て', known)).toEqual([
      { text: '#3 を見て' },
    ]);
  });

  it('単語の一部や、URL の断片は参照にしない', () => {
    expect(splitTicketRefs('abc#12 と https://x/y#12', known)).toEqual([
      { text: 'abc#12 と https://x/y#12' },
    ]);
  });

  it('文字を足さず、つなげると元の文に戻る', () => {
    const text = '#12 と me/web#3、そして #404。';
    expect(
      splitTicketRefs(text, known)
        .map((s) => ('text' in s ? s.text : s.ref))
        .join(''),
    ).toBe(text);
  });
});

describe('mentionedTickets（質問が触れたチケット）', () => {
  it('#n は、同じ番号の知っているチケットをすべて返す。知らない番号は無視する', () => {
    expect(mentionedTickets('#3 と #99', known).map((t) => t.id)).toEqual([
      'me/web#3',
      'me/app#3',
    ]);
    expect(mentionedTickets('me/app#12 と me/app#12', known)).toHaveLength(1);
  });
});
