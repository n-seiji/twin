import { el, errorText } from './dom';

/** 「PR を作って続ける」を出すときの文。ボタンの名前と、押したあとに起きること */
export const OPEN_PR_LABEL = 'PR を作って続ける';
const OPEN_PR_NOTE =
  '分身の本体が draft の PR を作り、続きを進めます（PR を手で作る必要はありません）';

/**
 * 実装の段階で止まっていて、ブランチは GitHub にあるのに PR が無いチケットのボタン。
 * 渡すのはチケットの id だけ。状態・ブランチ・PR は core が GitHub から確かめる。
 * 成功すると実行が始まり、画面は onRunState で描き直される。失敗したときだけ、理由を出して操作を戻す
 */
export function openPrButton(
  ticketId: string,
  /** 失敗を出す場所に使うクラス（ボタンのすぐ下に出す） */
  after?: () => void,
): HTMLElement {
  const status = el('p', { class: 'answer-error', role: 'alert' }, '');
  const button = el('button', { type: 'button' }, OPEN_PR_LABEL);
  button.addEventListener('click', () => {
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = '';
    button.textContent = 'PR を作っています…';
    void window.twin
      .openPullRequestAndContinue(ticketId)
      .then(() => after?.())
      .catch((e: unknown) => {
        status.textContent = errorText(e);
        button.disabled = false;
        button.textContent = OPEN_PR_LABEL;
      });
  });
  return el(
    'div',
    { class: 'open-pr' },
    el(
      'div',
      { class: 'row' },
      button,
      el('span', { class: 'muted' }, OPEN_PR_NOTE),
    ),
    status,
  );
}
