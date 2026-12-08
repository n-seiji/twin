import { describe, expect, it } from 'vitest';
import {
  TYPED_REPLY_MAX,
  TYPED_REPLY_TTL_MS,
  TypedReplyError,
  TypedReplyStore,
} from '../src/core/typed-replies';

const reply = (ticket = 'me/app#1') => ({
  ticket,
  consultationId: 10,
  option: 2,
  text: '2. この操作なしで続ける',
});

describe('TypedReplyStore', () => {
  it('推測できない id（UUID）を返し、1 回だけ取り出せる', () => {
    const store = new TypedReplyStore();
    const a = store.put(reply());
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(store.take(a, 'me/app#1').text).toBe('2. この操作なしで続ける');
    expect(() => store.take(a, 'me/app#1')).toThrow(TypedReplyError);
  });

  it('期限（10 分）を過ぎたら取り出せない。ちょうどは切れ', () => {
    let now = 1_000;
    const store = new TypedReplyStore(() => now);
    const a = store.put(reply());
    now += TYPED_REPLY_TTL_MS - 1;
    const b = store.put(reply('me/app#2'));
    expect(store.take(a, 'me/app#1')).toBeDefined();
    now += 1;
    expect(() => store.take(b, 'me/app#2')).not.toThrow();
    const c = store.put(reply());
    now += TYPED_REPLY_TTL_MS;
    expect(() => store.take(c, 'me/app#1')).toThrow(TypedReplyError);
  });

  it('別のチケットの id は取り出せず、預かった返答も消えない', () => {
    const store = new TypedReplyStore();
    const a = store.put(reply());
    expect(() => store.take(a, 'me/app#2')).toThrow(TypedReplyError);
    expect(store.take(a, 'me/app#1')).toBeDefined();
  });

  it('同じチケットの新しい返答は、前の返答を捨てる', () => {
    const store = new TypedReplyStore();
    const a = store.put(reply());
    const b = store.put(reply());
    expect(() => store.take(a, 'me/app#1')).toThrow(TypedReplyError);
    expect(store.take(b, 'me/app#1')).toBeDefined();
  });

  it('取り消しは捨てる。無い id、別のチケットの id は何もしない', () => {
    const store = new TypedReplyStore();
    const a = store.put(reply());
    store.discard(a, 'me/app#2');
    store.discard('nope', 'me/app#1');
    store.discard(a, 'me/app#1');
    store.discard(a, 'me/app#1');
    expect(() => store.take(a, 'me/app#1')).toThrow(TypedReplyError);
  });

  it('数の上限を超えたら、古いものから捨てる', () => {
    const store = new TypedReplyStore();
    const first = store.put(reply('t#0'));
    for (let i = 1; i <= TYPED_REPLY_MAX; i++) store.put(reply(`t#${i}`));
    expect(() => store.take(first, 't#0')).toThrow(TypedReplyError);
  });
});
