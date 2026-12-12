import {
  findKind,
  type KindColor,
  type KindDef,
  type KindIcon,
} from '../shared/definitions';
import type { TicketKind } from '../shared/types';
import { currentKinds } from './kinds';

/**
 * 種類の印（角丸の小さな四角に、線の絵）。種類ごとの見た目は、ここ（絵）と style.css の `.ki`（色）の 2 か所だけ。
 * 絵と色は definitions.yaml の種類が決める。絵は 24 の格子に描き、12px で出す（線は 1.5px）。
 */
export const KIND_GLYPH: Record<KindIcon | 'none', string> = {
  sparkle:
    '<path d="M12 3c.8 5.2 3.8 8.2 9 9-5.2.8-8.2 3.8-9 9-.8-5.2-3.8-8.2-9-9 5.2-.8 8.2-3.8 9-9z"/>',
  bug: '<rect x="7.5" y="8" width="9" height="12" rx="4.5"/><path d="M9.5 8a2.5 2.5 0 0 1 5 0M12 11v9M7.5 13H3.5M16.5 13h4M8 9.5 5 7.5M16 9.5l3-2M8 17.5l-3 2M16 17.5l3 2"/>',
  doc: '<path d="M6 3h8l5 5v13H6zM14 3v5h5M9.5 13h6M9.5 17h6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5.5 5.5"/>',
  wrench:
    '<path d="M14.5 4.5a5 5 0 0 0-4.6 6.9l-6.4 6.4a2.1 2.1 0 0 0 3 3l6.4-6.4a5 5 0 0 0 6.9-4.6l-3.2 3.2-3.3-.8-.8-3.3z"/>',
  question:
    '<circle cx="12" cy="12" r="9"/><path d="M9.2 9.5a2.9 2.9 0 0 1 5.6 1c0 1.9-2.8 2.2-2.8 4M12 17.6v.1"/>',
  chart: '<path d="M5 20v-9M12 20V4M19 20v-6"/>',
  box: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9"/>',
  none: '<circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none"/>',
};

export interface MarkSpec {
  icon: KindIcon | 'none';
  color: KindColor | 'none';
}

/** 種類から、印の絵と色。種類が無い（未判定、定義から消えた）ときは点だけ。色を持たない種類は無彩色 */
export const markSpec = (
  kind: Pick<KindDef, 'icon' | 'color'> | undefined,
): MarkSpec =>
  kind
    ? { icon: kind.icon, color: kind.color ?? 'none' }
    : { icon: 'none', color: 'none' };

/** 種類の定義から印を作る（編集画面の見本にも使う） */
export function kindMarkOf(
  kind: Pick<KindDef, 'icon' | 'color'> | undefined,
): HTMLElement {
  const { icon, color } = markSpec(kind);
  const node = document.createElement('span');
  node.className = 'ki';
  node.dataset.icon = icon;
  node.dataset.color = color;
  node.setAttribute('aria-hidden', 'true');
  // KIND_GLYPH は固定の文字列（外から来る値は入れない。icon は定義の検証で、色は CSS の属性の一致で、決まった名前に限られる）
  node.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${KIND_GLYPH[icon]}</svg>`;
  return node;
}

/** チケットの種類（id）の印。定義に無い id は、点だけの無彩色 */
export const kindMark = (kind: TicketKind | undefined): HTMLElement =>
  kindMarkOf(findKind(currentKinds(), kind));
