import type { Place } from './reply-flow';

/**
 * 数えている返答を渡してよい場所か（DOM に依存しない）。渡せるのは、文を打った場所で、その画面が出ていて、
 * その相談の入力と数える行が画面の中に見えているあいだだけ。同じ相談がほかの場所に出ていても、そちらでは渡さない
 */

export interface Where {
  /** 設定の画面などが全面にかぶさっている */
  covered(): boolean;
  /** 「PR を見る」が全面を持っている（そのあいだ、ホームとチケットの面は隠れている） */
  reviewOpen(): boolean;
  /** 「PR を見る」の、その相談の入力と数える行が見えているか */
  reviewShows(key: string): boolean;
  view(): 'home' | 'tickets';
  /** ホームの先頭の相談の鍵（答えている最中、相談が無いときは undefined） */
  homeKey(): string | undefined;
  /** チケットの右の面の、いまの相談の鍵（面が選んだチケットで描き終わっていないときは undefined） */
  paneKey(): string | undefined;
  /** その場所の入力と数える行が、画面の中に見えているか（ホーム、チケットの面） */
  inputVisible(place: 'home' | 'pane'): boolean;
}

export function isShownAt(w: Where, key: string, place: Place): boolean {
  if (w.covered()) return false;
  if (place === 'review') return w.reviewOpen() && w.reviewShows(key);
  if (w.reviewOpen()) return false;
  if (place === 'home')
    return w.view() === 'home' && w.homeKey() === key && w.inputVisible('home');
  return (
    w.view() === 'tickets' && w.paneKey() === key && w.inputVisible('pane')
  );
}
