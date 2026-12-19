import { describe, expect, it } from 'vitest';
import { PANE_MIN, clampPaneWidth } from '../src/renderer/pane-resize';

describe('チケットの右の面の幅', () => {
  it('狭すぎる幅は読める下限に、広すぎる幅は、一覧に 420px を残す上限に収める', () => {
    expect(clampPaneWidth(10, 1400)).toBe(PANE_MIN);
    expect(clampPaneWidth(5000, 1400)).toBe(980);
  });
  it('ウィンドウが狭いときも、下限は割らない', () => {
    expect(clampPaneWidth(500, 700)).toBe(PANE_MIN);
  });
  it('範囲の中の幅は、整数にしてそのまま使う', () => {
    expect(clampPaneWidth(500.4, 1400)).toBe(500);
  });
});
