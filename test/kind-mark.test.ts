import { describe, expect, it } from 'vitest';
import { DEFAULT_DEFINITIONS, KIND_ICONS } from '../src/shared/definitions';
import { KIND_GLYPH, markSpec } from '../src/renderer/kind-mark';

describe('種類の印', () => {
  it('選べる絵すべてに、線の絵がある（足りない名前があると、印が空になる）', () => {
    for (const icon of KIND_ICONS)
      expect(KIND_GLYPH[icon]).toMatch(/<(path|circle|rect)/);
  });

  it('種類が持つ絵と色が、そのまま印になる', () => {
    const bug = DEFAULT_DEFINITIONS.kinds.find((k) => k.id === 'bug')!;
    expect(markSpec(bug)).toEqual({ icon: 'bug', color: 'red' });
  });

  it('色を持たない種類は、無彩色の印になる', () => {
    expect(markSpec({ icon: 'chart', color: undefined })).toEqual({
      icon: 'chart',
      color: 'none',
    });
  });

  it('種類が定義に無い（未判定・消えた種類）ときは、点だけの無彩色の印になる', () => {
    expect(markSpec(undefined)).toEqual({ icon: 'none', color: 'none' });
  });
});
