import type { OpenPullRequestOffer } from '../shared/types';
import { el, errorText } from './dom';

/** 「PR を作って続ける」を出すときの文。ボタンの名前と、押したあとに起きること */
export const OPEN_PR_LABEL = 'PR を作って続ける';
/** 相談への答えが「PR を作る」ことではないときのボタン。押すと、いまの相談には答えずに先へ進むことを、名前で伝える */
export const OPEN_PR_REPLACES_LABEL =
  'この相談には答えず、PR を作って先へ進める';
const OPEN_PR_NOTE =
  '分身の本体が draft の PR を作り、続きを進めます（PR を手で作る必要はありません）';
const OPEN_PR_REPLACES_NOTE =
  '上の相談は答えたことになりません。分身が聞いていることが PR の作成ではないときは、選択肢に答えてください';

interface Progress {
  running: boolean;
  error: string;
}

/**
 * 押したあとの状態（作っている最中、失敗の理由）。画面は一覧の読み直しや会話の動きで描き直されて、ボタンも作り直されるので、
 * ボタンではなくここに持つ。完了や失敗を、いま画面にあるボタンに出すため、最後に作ったボタンの更新も持つ
 */
const progress = new Map<string, Progress>();
const latest = new Map<string, () => void>();

/**
 * 実装の段階で止まっていて、ブランチは GitHub にあるのに PR が無いチケットのボタン。
 * 渡すのはチケットの id だけ。状態・ブランチ・PR・相談の種類は core が確かめる。
 * 成功すると実行が始まり、画面は onRunState で描き直される。失敗したときだけ、理由を出して操作を戻す。
 * replaces のときは、選択肢の答えではないことが分かるよう、控えめなボタン（secondary）で、名前を変えて出す。
 * 打った文の返答が動いているあいだ（blocked）は押せない（その返答と、同じ相談に二重に答えないため）
 */
export function openPrButton(
  ticketId: string,
  /** 失敗を出す場所に使うクラス（ボタンのすぐ下に出す） */
  after?: () => void,
  offer: OpenPullRequestOffer = 'answer',
  blocked = false,
): HTMLElement {
  const label = offer === 'replaces' ? OPEN_PR_REPLACES_LABEL : OPEN_PR_LABEL;
  const status = el('p', { class: 'answer-error', role: 'alert' }, '');
  const button = el(
    'button',
    { type: 'button', ...(offer === 'replaces' ? { class: 'secondary' } : {}) },
    label,
  );
  const show = () => {
    const p = progress.get(ticketId);
    button.disabled = blocked || Boolean(p?.running);
    button.textContent = p?.running ? 'PR を作っています…' : label;
    status.textContent = p?.error ?? '';
  };
  latest.set(ticketId, show);
  show();
  button.addEventListener('click', () => {
    if (button.disabled) return;
    progress.set(ticketId, { running: true, error: '' });
    latest.get(ticketId)?.();
    void window.twin
      .openPullRequestAndContinue(ticketId)
      .then(() => {
        // 残すと、あとで同じチケットに出る別の申し出が、「作っています…」のまま押せなくなる。
        // 実行が始まれば、申し出は一覧の読み直しで消え、core も実行中の二重の開始を断る
        progress.delete(ticketId);
        after?.();
        latest.get(ticketId)?.();
      })
      .catch((e: unknown) => {
        progress.set(ticketId, { running: false, error: errorText(e) });
        latest.get(ticketId)?.();
      });
  });
  return el(
    'div',
    { class: 'open-pr' },
    el(
      'div',
      { class: 'row' },
      button,
      el(
        'span',
        { class: 'muted' },
        offer === 'replaces' ? OPEN_PR_REPLACES_NOTE : OPEN_PR_NOTE,
      ),
    ),
    status,
  );
}
