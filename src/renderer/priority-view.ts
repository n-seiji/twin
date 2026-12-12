import { flipPriority, type TicketPriority } from '../shared/priority';
import { errorText, el } from './dom';
import type { Ticket } from '../shared/types';

/** 優先度（急ぎ × 大事）の描画。チケットの面の 1 行（急ぎ・大事の切り替えと理由）。値は必ず textContent で入れる */

const WHO: Record<TicketPriority['by'], string> = {
  twin: '分身の判断',
  owner: 'あなたが設定',
};

/** 1 行の説明（だれが付けたか、理由）。付いていなければ、まだ付いていない旨 */
function priorityNote(p: TicketPriority | undefined): string {
  if (!p) return 'まだ付いていません。ここで付けることもできます';
  return p.reason ? `${WHO[p.by]}: ${p.reason}` : WHO[p.by];
}

/**
 * 急ぎ・大事の切り替え 2 つ。押すと、もう一方はそのままで、押した方だけ反転して記録する。
 * 記録しているあいだは 2 つとも押せない（続けて押して、前の変更を戻さないように）。
 * 記録できたら、返ってきた値で自分の状態を更新して onSaved に渡す（一覧は読み直さず、呼び出し側が持つ一覧に当てる）。
 * 失敗は、押せるようにして、横に短く出す
 */
function priorityToggles(
  t: Pick<Ticket, 'id' | 'priority'>,
  onSaved: (priority: TicketPriority) => void,
): HTMLElement {
  let current = {
    urgent: t.priority?.urgent ?? false,
    important: t.priority?.important ?? false,
  };
  const buttons: Record<'urgent' | 'important', HTMLButtonElement> = {
    urgent: el('button', { type: 'button', class: 'prio-toggle' }, '急ぎ'),
    important: el('button', { type: 'button', class: 'prio-toggle' }, '大事'),
  };
  const error = el('span', { class: 'prio-error', role: 'alert' });
  const show = (saving: boolean) => {
    for (const key of ['urgent', 'important'] as const) {
      buttons[key].setAttribute('aria-pressed', String(current[key]));
      buttons[key].disabled = saving;
    }
  };
  const press = (key: 'urgent' | 'important') => {
    error.textContent = '';
    show(true);
    window.twin.setTicketPriority(t.id, flipPriority(current, key)).then(
      (saved) => {
        current = { urgent: saved.urgent, important: saved.important };
        show(false);
        onSaved(saved);
      },
      (e: unknown) => {
        show(false);
        error.textContent = `記録できませんでした: ${errorText(e)}`;
      },
    );
  };
  for (const key of ['urgent', 'important'] as const)
    buttons[key].addEventListener('click', () => press(key));
  show(false);
  return el(
    'span',
    { class: 'prio-toggles', role: 'group', 'aria-label': '優先度' },
    buttons.urgent,
    buttons.important,
    error,
  );
}

/** チケットの面の 1 行: 切り替えと、だれがなぜそう付けたか */
export function priorityLine(
  t: Ticket,
  onSaved: (priority: TicketPriority) => void,
): HTMLElement {
  // 1 行に切って出すので、全文は title に持たせる
  const note = el('span', { class: 'prio-note muted' });
  const show = (p: TicketPriority | undefined) => {
    const text = priorityNote(p);
    note.textContent = text;
    note.title = text;
  };
  show(t.priority);
  return el(
    'div',
    { class: 'prio-line' },
    priorityToggles(t, (saved) => {
      show(saved);
      onSaved(saved);
    }),
    note,
  );
}
