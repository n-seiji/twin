import { el, errorText } from './dom';
import type { TidyAction } from './ticket-tidy';

/**
 * 片付けの操作 1 つ。確かめてから行い、失敗したら理由を出し、成功したら読み直す。
 * チケットの面の下、一覧の行のメニュー、ホームの相談のカードの 3 か所が、同じ部品を使う（確認・実行・失敗の扱いを揃えるため）
 */
export function tidyButton(
  action: TidyAction,
  ticketId: string,
  o: {
    class: string;
    role?: string;
    /** 成功したあと（一覧と面を読み直す） */
    refresh: () => void;
    /** 押せない（返答を数えている、答えを送っている最中） */
    disabled?: boolean;
    /** 押した直後（メニューを閉じるなど）。確認より前に呼ぶ */
    pressed?: () => void;
    /** 失敗の出し方。省くと警告の窓。ホームでは、相談の結果の欄に出す */
    failed?: (message: string) => void;
  },
): HTMLButtonElement {
  const button = el(
    'button',
    {
      type: 'button',
      class: o.class,
      disabled: o.disabled === true,
      ...(o.role ? { role: o.role } : {}),
      onclick: () => {
        o.pressed?.();
        if (!window.confirm(action.confirm)) return;
        button.disabled = true;
        action.run(ticketId).then(o.refresh, (e: unknown) => {
          button.disabled = false;
          (o.failed ?? ((m) => window.alert(m)))(errorText(e));
        });
      },
    },
    action.label,
  );
  return button;
}
