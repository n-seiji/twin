/**
 * 画面に許す権限は、マイク（音声だけの media。R-33 の声の入力）だけ。ほかは既定のままだとすべて許されてしまうので、断る。
 * 画面が使う権限が要る API（通知、クリップボード、位置情報など）は、いまのところ無い。
 */

/**
 * 要求元が、アプリ自身の画面か。ownUrl は、配ったアプリでは index.html の file:// URL、開発では Vite の開発サーバーの URL。
 * file:// は origin で見分けられない（どれも同じ）ので、ハッシュと問い合わせを除いた URL 全体で比べる
 */
export function isOwnPage(requestingUrl: string | undefined, ownUrl: string) {
  if (!requestingUrl) return false;
  try {
    const url = new URL(requestingUrl);
    const own = new URL(ownUrl);
    if (own.protocol === 'file:')
      return (
        url.protocol === 'file:' &&
        url.host === own.host &&
        url.pathname === own.pathname
      );
    return url.origin === own.origin;
  } catch {
    return false;
  }
}

/** 要求（setPermissionRequestHandler）。details.mediaTypes のすべてが audio のときだけ */
export function allowRequest(
  permission: string,
  mediaTypes: readonly string[] | undefined,
  requestingUrl: string | undefined,
  ownUrl: string,
): boolean {
  return (
    permission === 'media' &&
    isOwnPage(requestingUrl, ownUrl) &&
    !!mediaTypes?.length &&
    mediaTypes.every((type) => type === 'audio')
  );
}

/** 確認（setPermissionCheckHandler）。details.mediaType が audio のときだけ */
export function allowCheck(
  permission: string,
  mediaType: string | undefined,
  requestingUrl: string | undefined,
  ownUrl: string,
): boolean {
  return (
    permission === 'media' &&
    mediaType === 'audio' &&
    isOwnPage(requestingUrl, ownUrl)
  );
}
