import { splitHandle } from './split-handle';

export const PANE_MIN = 360;
const PANE_DEFAULT_MAX = 720;
/** 右の面を広げても、左の一覧に残す幅 */
const MAP_MIN = 420;

export const clampPaneWidth = (px: number, windowWidth: number): number =>
  Math.round(
    Math.min(Math.max(PANE_MIN, windowWidth - MAP_MIN), Math.max(PANE_MIN, px)),
  );

/** 既定の幅は、ウィンドウ幅の 36%（360〜720px） */
const defaultPaneWidth = (windowWidth: number): number =>
  Math.round(
    Math.min(PANE_DEFAULT_MAX, Math.max(PANE_MIN, windowWidth * 0.36)),
  );

/** ダイヤの左の一覧と右の面の境目のつまみ */
export const paneResizeHandle = (): HTMLElement =>
  splitHandle({
    key: 'twin.diagramWidth',
    cssVar: '--pane-w',
    className: 'split-handle pane-resize',
    label: '右の面の幅',
    clamp: (px) => clampPaneWidth(px, window.innerWidth),
    fallback: () => defaultPaneWidth(window.innerWidth),
  });
