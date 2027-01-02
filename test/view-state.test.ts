import { describe, expect, it, vi } from 'vitest';
import {
  consultIds,
  loadConsultIds,
  saveConsultIds,
  normalizeView,
  reviewFromHash,
  ticketFromHash,
  ticketHash,
} from '../src/renderer/view-state';

describe('normalizeView', () => {
  it('覚えていた画面がチケットならチケット、それ以外はホーム', () => {
    expect(normalizeView('tickets')).toBe('tickets');
    expect(normalizeView('home')).toBe('home');
    expect(normalizeView(null)).toBe('home');
    expect(normalizeView('???')).toBe('home');
  });
  it('前の版で覚えた「ダイヤ」（diagram）と「ボード」は、同じく全チケットを見る画面なので、チケットとして開く', () => {
    expect(normalizeView('diagram')).toBe('tickets');
    expect(normalizeView('board')).toBe('tickets');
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

describe('「PR を見る」画面の URL ハッシュ', () => {
  it('チケットの id のあとに &review を付けて出し入れでき、チケットの選びは変わらない', () => {
    const hash = ticketHash('n-seiji/twin#42', true);
    expect(hash.endsWith('&review')).toBe(true);
    expect(ticketFromHash(hash)).toBe('n-seiji/twin#42');
    expect(reviewFromHash(hash)).toBe(true);
    expect(reviewFromHash(ticketHash('n-seiji/twin#42'))).toBe(false);
  });
  it('チケットが無いハッシュ、知らない付け足し、壊れたハッシュは、画面を開かない', () => {
    expect(ticketHash(undefined, true)).toBe('');
    expect(reviewFromHash('#review')).toBe(false);
    expect(reviewFromHash('#ticket=a%2Fb%231&other')).toBe(false);
    expect(ticketFromHash('#ticket=a%2Fb%231&other')).toBeUndefined();
    expect(reviewFromHash('#ticket=%E0%A4%A&review')).toBe(false);
  });
});

describe('起動時に先に読む相談', () => {
  it('まとめの中も数え、列の先頭から3件の ID だけを保存する', () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storage.get(k),
      setItem: (k: string, v: string) => storage.set(k, v),
      removeItem: (k: string) => storage.delete(k),
    });
    try {
      const row = (...numbers: number[]) => ({
        tickets: numbers.map((n) => ({ id: 'a/b#' + n, title: '題' })),
      });
      saveConsultIds([row(3, 2), row(4, 1)]);
      expect([...storage.values()]).toEqual(['["a/b#3","a/b#2","a/b#4"]']);
      expect(loadConsultIds(['a/b'])).toEqual(['a/b#3', 'a/b#2', 'a/b#4']);
      saveConsultIds([]);
      expect(storage.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('不正な値、対象外、重複は読み飛ばし、4件以上の配列は使わない', () => {
    for (const raw of [
      'a/b#1',
      '"a/b#1"',
      '{}',
      '[',
      '["a/b#1","a/b#2","a/b#3","a/b#4"]',
    ])
      expect(consultIds(raw, ['a/b'])).toEqual([]);
    expect(consultIds('["a/b#1","a/b#1","z/b#2"]', ['a/b'])).toEqual(['a/b#1']);
    expect(consultIds('[null,1,"a/b#1"]', ['a/b'])).toEqual(['a/b#1']);
  });
});
