import type { TicketKind } from '../shared/types';

/**
 * 種類の印（角丸の小さな四角に、10px の線の絵）。種類ごとの見た目はここ（絵）と style.css の `.ki`（色: --kc）の 2 か所だけ。
 * 種類を足す・色や絵を種類のデータから決めるときは、この関数と `.ki` だけを差し替える
 */
const GLYPH: Record<TicketKind | 'none', string> = {
  feature: '<path d="M5 2v6M2 5h6"/>',
  bug: '<circle cx="5" cy="5.4" r="2.2"/><path d="M5 1.8v1.4M2 4.2l1 .5M8 4.2l-1 .5"/>',
  docs: '<path d="M2 3h6M2 5h6M2 7h4"/>',
  investigation: '<circle cx="4.3" cy="4.3" r="2.4"/><path d="m6.2 6.2 2 2"/>',
  none: '<circle cx="5" cy="5" r="1.4" fill="currentColor" stroke="none"/>',
};

export function kindMark(kind: TicketKind | undefined): HTMLElement {
  const node = document.createElement('span');
  const key = kind ?? 'none';
  node.className = 'ki';
  node.dataset.kind = key;
  node.setAttribute('aria-hidden', 'true');
  // GLYPH は固定の文字列（外から来る値は入れない）
  node.innerHTML = `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round">${GLYPH[key]}</svg>`;
  return node;
}
