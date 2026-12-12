/**
 * その要素が、いま本人の目に見えているか。ウィンドウが見えていて、要素が隠されておらず、全体が画面の中にある。
 * 数えている返答を渡してよいかの判断に使うので、分からないときは見えていないと答える
 */
export function onScreen(node: HTMLElement | undefined): boolean {
  if (!node?.isConnected || document.visibilityState !== 'visible')
    return false;
  const r = node.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return false;
  const root = document.documentElement;
  return (
    r.top >= 0 &&
    r.left >= 0 &&
    r.bottom <= root.clientHeight &&
    r.right <= root.clientWidth
  );
}
