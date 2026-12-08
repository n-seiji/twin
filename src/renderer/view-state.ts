/** 画面（ホームかダイヤ）と、ダイヤで選んだチケットの覚え方。画面は localStorage（twin.view）、選んだチケットは URL のハッシュ */

export type ViewId = 'home' | 'diagram';

export const VIEW_KEY = 'twin.view';

/** 前の版が覚えた 'board'（全チケットを見る画面）は、ダイヤで開く */
export const normalizeView = (raw: string | null): ViewId =>
  raw === 'diagram' || raw === 'board' ? 'diagram' : 'home';

export const ticketHash = (id: string | undefined): string =>
  id ? `#ticket=${encodeURIComponent(id)}` : '';

export function ticketFromHash(hash: string): string | undefined {
  const m = /^#ticket=(.+)$/.exec(hash);
  if (!m) return undefined;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    // 壊れたハッシュは、選んでいないのと同じに扱う
    return undefined;
  }
}
