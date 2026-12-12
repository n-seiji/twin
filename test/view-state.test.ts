import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  loadRouteCollapsed,
  loadRouteOrder,
  normalizeView,
  saveRouteCollapsed,
  saveRouteOrder,
  reviewFromHash,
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

describe('路線図の並びと畳んだ組の覚え方', () => {
  const stub = (store: Record<string, string>) =>
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => {
        store[k] = v;
      },
    });
  afterEach(() => vi.unstubAllGlobals());

  it('何も覚えていなければ、種類の並びで、畳んだ組は無い', () => {
    stub({});
    expect(loadRouteOrder()).toBe('kind');
    expect(loadRouteCollapsed().size).toBe(0);
  });
  it('保存した値を読み戻せる', () => {
    stub({});
    saveRouteOrder('priority');
    saveRouteCollapsed(new Set(['kind:bug', 'prio:both']));
    expect(loadRouteOrder()).toBe('priority');
    expect([...loadRouteCollapsed()]).toEqual(['kind:bug', 'prio:both']);
  });
  it('壊れた値は既定に戻す', () => {
    stub({ 'twin.route.order': 'x', 'twin.route.collapsed': '{oops' });
    expect(loadRouteOrder()).toBe('kind');
    expect(loadRouteCollapsed().size).toBe(0);
  });
});
