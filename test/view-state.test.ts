import { describe, expect, it } from 'vitest';
import {
  normalizeView,
  ticketFromHash,
  ticketHash,
} from '../src/renderer/view-state';

describe('normalizeView', () => {
  it('覚えていた画面が ダイヤ ならダイヤ、それ以外はホーム', () => {
    expect(normalizeView('diagram')).toBe('diagram');
    expect(normalizeView('home')).toBe('home');
    expect(normalizeView(null)).toBe('home');
    expect(normalizeView('???')).toBe('home');
  });
  it('前の版で覚えた「ボード」は、全チケットを見る画面だったダイヤとして開く', () => {
    expect(normalizeView('board')).toBe('diagram');
  });
});

describe('選んだチケットの URL ハッシュ', () => {
  it('チケットの id を出し入れできる（owner/repo#n の # と / を含めて）', () => {
    const hash = ticketHash('n-seiji/twin#42');
    expect(hash.startsWith('#ticket=')).toBe(true);
    expect(hash.slice(1)).not.toContain('#');
    expect(ticketFromHash(hash)).toBe('n-seiji/twin#42');
  });
  it('選んでいなければ空。読めないハッシュは無かったことにする', () => {
    expect(ticketHash(undefined)).toBe('');
    expect(ticketFromHash('')).toBeUndefined();
    expect(ticketFromHash('#other')).toBeUndefined();
    expect(ticketFromHash('#ticket=')).toBeUndefined();
    expect(ticketFromHash('#ticket=%E0%A4%A')).toBeUndefined();
  });
});
