import { describe, expect, it } from 'vitest';
import {
  CHAT_MAX,
  CHAT_MIN,
  clampChatWidth,
} from '../src/renderer/chat-resize';

describe('「分身に聞く」の幅', () => {
  it('狭すぎる・広すぎる幅は、読める範囲に収める', () => {
    expect(clampChatWidth(10)).toBe(CHAT_MIN);
    expect(clampChatWidth(5000)).toBe(CHAT_MAX);
  });
  it('範囲の中の幅は、整数にしてそのまま使う', () => {
    expect(clampChatWidth(420.4)).toBe(420);
  });
});
