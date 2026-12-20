/** 画面（ホームかチケット）と、チケットの一覧で選んだチケットの覚え方。画面は localStorage（twin.view）、選んだチケットは URL のハッシュ */

export type ViewId = 'home' | 'tickets';

export const VIEW_KEY = 'twin.view';

/** 前の版が覚えた 'diagram'（チケット）と 'board' は、同じく全チケットを見る画面（チケット）で開く */
export const normalizeView = (raw: string | null): ViewId =>
  raw === 'tickets' || raw === 'diagram' || raw === 'board'
    ? 'tickets'
    : 'home';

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

/** 声（R-31）の入り切り。覚えていなければ切 */
export const VOICE_KEY = 'twin.voice';

export function loadVoiceOn(): boolean {
  try {
    return localStorage.getItem(VOICE_KEY) === 'on';
  } catch {
    return false;
  }
}
export function saveVoiceOn(on: boolean): void {
  try {
    localStorage.setItem(VOICE_KEY, on ? 'on' : 'off');
  } catch {
    // 覚えられなくても、画面は動く
  }
}
