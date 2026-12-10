/** 画面（ホームかダイヤ）と、ダイヤで選んだチケットの覚え方。画面は localStorage（twin.view）、選んだチケットは URL のハッシュ */

export type ViewId = 'home' | 'diagram';

export const VIEW_KEY = 'twin.view';

/** 前の版が覚えた 'board'（全チケットを見る画面）は、ダイヤで開く */
export const normalizeView = (raw: string | null): ViewId =>
  raw === 'diagram' || raw === 'board' ? 'diagram' : 'home';

/** ダイヤの左に出すもの。路線図（既定）か、急ぎ × 大事の 4 象限 */
export type MapMode = 'route' | 'priority';
export const MAP_MODE_KEY = 'twin.map';

export function loadMapMode(): MapMode {
  try {
    return localStorage.getItem(MAP_MODE_KEY) === 'priority'
      ? 'priority'
      : 'route';
  } catch {
    return 'route';
  }
}
export function saveMapMode(m: MapMode): void {
  try {
    localStorage.setItem(MAP_MODE_KEY, m);
  } catch {
    // 覚えられなくても、画面は動く
  }
}

/** 「PR を見る」画面を開いているときは、チケットの id のあとに &review を付ける（id の中の & は encode されるので、混ざらない） */
export const ticketHash = (id: string | undefined, review = false): string =>
  id ? `#ticket=${encodeURIComponent(id)}${review ? '&review' : ''}` : '';

const TICKET_HASH = /^#ticket=([^&]+)(&review)?$/;

export function ticketFromHash(hash: string): string | undefined {
  const m = TICKET_HASH.exec(hash);
  if (!m) return undefined;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    // 壊れたハッシュは、選んでいないのと同じに扱う
    return undefined;
  }
}

/** ハッシュが「PR を見る」画面を指しているか（チケットが読めるときだけ） */
export const reviewFromHash = (hash: string): boolean =>
  ticketFromHash(hash) !== undefined &&
  TICKET_HASH.exec(hash)?.[2] === '&review';

/** 最後に見た画面（覚えていなければホーム） */
export function loadView(): ViewId {
  try {
    return normalizeView(localStorage.getItem(VIEW_KEY));
  } catch {
    return 'home';
  }
}
export function saveView(v: ViewId): void {
  try {
    localStorage.setItem(VIEW_KEY, v);
  } catch {
    // 覚えられなくても、画面は動く
  }
}
