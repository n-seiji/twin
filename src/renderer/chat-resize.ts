import { splitHandle } from './split-handle';

export const CHAT_MIN = 280;
export const CHAT_MAX = 760;
const CHAT_DEFAULT = 356;

export const clampChatWidth = (px: number): number =>
  Math.round(Math.min(CHAT_MAX, Math.max(CHAT_MIN, px)));

/** ホームと「分身に聞く」の境目のつまみ */
export const chatResizeHandle = (): HTMLElement =>
  splitHandle({
    key: 'twin.chatWidth',
    cssVar: '--chat-w',
    className: 'split-handle chat-resize',
    label: '「分身に聞く」の幅',
    clamp: clampChatWidth,
    fallback: () => CHAT_DEFAULT,
  });
