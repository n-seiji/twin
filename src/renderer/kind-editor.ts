import {
  KIND_COLORS,
  KIND_ICONS,
  KIND_ID,
  type KindColor,
  type KindDef,
  type KindIcon,
} from '../shared/definitions';
import { STAGE_LABEL, type Stage } from '../shared/types';
import { clear, el, errorText, restoreFocus } from './dom';
import {
  STAGE_ORDER,
  addKind,
  canMoveKind,
  explainSaveError,
  moveKind,
  openTicketCount,
  removeKind,
  restoreKind,
  sameKinds,
  setKindId,
  toggleStage,
  updateKind,
  type RemovedKind,
} from './kind-edit';
import { kindMarkOf } from './kind-mark';
import {
  currentKinds,
  currentPriority,
  definitionsWarning,
  loadDefinitions,
  setDefinitions,
} from './kinds';
import { lineOf } from './procedure';

/**
 * 「手順と任せ方」の「種類」。definitions.yaml の種類を、画面で足す・直す・消す・並べ替える。
 * 下書きはこの画面が持ち、保存で core に丸ごと送る（core が検証して、YAML のコメントを残して書く）。
 * 文字の入力は下書きだけを変え、構造が変わる操作（絵・色・手順・並べ替え・追加・削除）だけ描き直す
 */

const ICON_LABEL: Record<KindIcon, string> = {
  sparkle: '星',
  bug: '虫',
  doc: '書類',
  search: '虫めがね',
  wrench: '工具',
  question: '疑問',
  chart: 'グラフ',
  box: '箱',
};

const COLOR_LABEL: Record<KindColor, string> = {
  blue: '青',
  green: '緑',
  red: '赤',
  orange: '橙',
  purple: '紫',
  yellow: '黄',
};

const FIRST_NOTE =
  '先頭の種類は、種類が決まっていないチケットの受け皿です。そのため報告だけにはできません';

const REMOVED_NOTE =
  'まだ進めていないチケットは振り分け直され、もう進んでいるものは止まって、種類を選び直すよう聞きます';

type Count =
  | { state: 'loading' }
  | { state: 'known'; open: number }
  | { state: 'failed'; why: string };

interface Removal {
  item: RemovedKind;
  count: Count;
}

export function mountKindEditor(root: HTMLElement): void {
  /** 最後に保存した（または読んだ）種類。下書きとの差で、変更の有無を決める */
  let saved: readonly KindDef[] = currentKinds();
  let draft: KindDef[] = [...saved];
  let removals: Removal[] = [];
  let errors: string[] = [];
  let status = '';
  let saving = false;
  const open = new Set<string>();

  const dirty = () => !sameKinds(draft, saved);
  const isSaved = (id: string) => saved.some((k) => k.id === id);
  const change = (next: KindDef[]) => {
    draft = next;
    status = '';
  };

  function adopt(kinds: readonly KindDef[]): void {
    saved = kinds;
    draft = [...kinds];
    removals = [];
    errors = [];
  }

  async function reload(): Promise<void> {
    await loadDefinitions();
    // 書きかけの変更は、読み直しで失わない
    if (!dirty() && !saving) adopt(currentKinds());
    render();
  }

  async function remove(id: string): Promise<void> {
    const { rest, removed } = removeKind(draft, id);
    change(rest);
    open.delete(id);
    // 保存前に足しただけの種類は、チケットが持っていないので、何も出さずに消す
    if (!isSaved(id)) return render();
    const removal: Removal = { item: removed, count: { state: 'loading' } };
    removals = [...removals, removal];
    render();
    try {
      const tickets = await window.twin.listTickets();
      removal.count = { state: 'known', open: openTicketCount(tickets, id) };
    } catch (error) {
      removal.count = { state: 'failed', why: errorText(error) };
    }
    render();
  }

  function restore(removal: Removal): void {
    removals = removals.filter((r) => r !== removal);
    change(restoreKind(draft, removal.item));
    render();
  }

  async function save(): Promise<void> {
    saving = true;
    errors = [];
    status = '保存しています…';
    render();
    try {
      const next = await window.twin.saveDefinitions({
        kinds: draft,
        priority: currentPriority(),
      });
      setDefinitions(next);
      adopt(next.definitions.kinds);
      status = '保存しました';
      // 手順の表とダイヤの一覧は、新しい定義で描き直す
      window.dispatchEvent(new CustomEvent('twin:config'));
    } catch (error) {
      errors = explainSaveError(errorText(error), draft);
      status = '';
    } finally {
      saving = false;
      render();
    }
  }

  // ---- 部品 ----

  const field = (label: string, control: HTMLElement, hint?: string) =>
    el(
      'div',
      { class: 'ke-field' },
      el('span', { class: 'ke-label' }, label),
      el('div', { class: 'ke-control' }, control),
      hint ? el('p', { class: 'muted ke-hint' }, hint) : null,
    );

  function picks<T extends string>(
    key: string,
    label: string,
    values: readonly T[],
    current: T | undefined,
    mark: (value: T) => HTMLElement,
    name: (value: T) => string,
    choose: (value: T) => void,
    none?: { label: string; choose: () => void },
  ): HTMLElement {
    const button = (
      part: string,
      text: string,
      pressed: boolean,
      onclick: () => void,
      content: HTMLElement | string,
    ) =>
      el(
        'button',
        {
          type: 'button',
          class: 'ke-pick',
          'data-key': `${key}:${part}`,
          title: text,
          'aria-label': text,
          'aria-pressed': String(pressed),
          onclick,
        },
        content,
      );
    return el(
      'div',
      { class: 'ke-picks', role: 'group', 'aria-label': label },
      ...(none
        ? [
            button(
              'none',
              none.label,
              current === undefined,
              none.choose,
              el('span', { class: 'ke-none' }, none.label),
            ),
          ]
        : []),
      ...values.map((v) =>
        button(v, name(v), current === v, () => choose(v), mark(v)),
      ),
    );
  }

  /** 手順。ダイヤと同じ線と駅で、駅を押して通る・通らないを切り替える */
  function routeEditor(k: KindDef): HTMLElement {
    const line = lineOf(k.id, k.name, k.route, [...STAGE_ORDER]);
    return el(
      'div',
      { class: 'rt ke-route', style: `--n:${STAGE_ORDER.length}` },
      el(
        'div',
        { class: 'rt-cols', 'aria-hidden': 'true' },
        el('span'),
        ...STAGE_ORDER.map((s) => el('span', {}, STAGE_LABEL[s])),
      ),
      el(
        'div',
        { class: 'rt-row' },
        el('span', { class: 'rt-kind' }, '通る駅'),
        ...line.cells.map((c) => {
          const lines = c.through
            ? ' thru il'
            : c.stops
              ? `${c.first ? '' : ' l il'}${c.last ? '' : ' r ir'}`
              : '';
          const blocked =
            c.stage === 'done' ||
            (c.stage === 'implementation' && k.changes === 'none');
          return el(
            'span',
            { class: `dg-cell${lines}` },
            c.stops ? el('i', { class: 'mk passed' }) : null,
            el('button', {
              type: 'button',
              class: 'ke-stop',
              'data-key': `${k.id}:stop:${c.stage}`,
              'aria-pressed': String(c.stops),
              'aria-label': `${STAGE_LABEL[c.stage]}: ${c.stops ? '通る' : '通らない'}`,
              title:
                c.stage === 'done'
                  ? '完了は必ず通ります'
                  : blocked
                    ? '報告だけの種類は、実装を通りません'
                    : `${STAGE_LABEL[c.stage]}を${c.stops ? '通らない' : '通る'}`,
              disabled: blocked,
              onclick: () => {
                change(
                  updateKind(draft, k.id, {
                    route: toggleStage(k.route, c.stage as Stage),
                  }),
                );
                render();
              },
            }),
          );
        }),
      ),
    );
  }

  function kindRow(k: KindDef, index: number): HTMLElement {
    let id = k.id;
    const nameLabel = el(
      'span',
      { class: 'ke-name' },
      k.name || '（名前なし）',
    );
    const definitionLabel = el('span', { class: 'ke-def muted' }, k.definition);
    const move = (delta: -1 | 1, text: string, glyph: string) =>
      el(
        'button',
        {
          type: 'button',
          class: 'secondary small ke-move',
          'aria-label': `${k.name || id}を${text}`,
          title: text,
          'data-key': `${k.id}:move:${delta}`,
          disabled: !canMoveKind(draft, id, delta),
          onclick: (e) => {
            // summary の中のボタンなので、押しても開閉しない
            e.preventDefault();
            e.stopPropagation();
            change(moveKind(draft, id, delta));
            render();
          },
        },
        glyph,
      );

    const nameInput = el('input', {
      type: 'text',
      value: k.name,
      maxlength: '40',
      'aria-label': '呼び名',
      oninput: (e) => {
        const value = (e.target as HTMLInputElement).value;
        change(updateKind(draft, id, { name: value }));
        nameLabel.textContent = value || '（名前なし）';
        syncBar();
      },
    });
    const definition = el(
      'textarea',
      {
        rows: '3',
        maxlength: '400',
        'aria-label': '定義',
        oninput: (e) => {
          const value = (e.target as HTMLTextAreaElement).value;
          change(updateKind(draft, id, { definition: value }));
          definitionLabel.textContent = value;
          syncBar();
        },
      },
      k.definition,
    );
    const changes = el(
      'select',
      {
        'aria-label': '変更',
        'data-key': `${k.id}:changes`,
        onchange: (e) => {
          const value = (e.target as HTMLSelectElement)
            .value as KindDef['changes'];
          change(updateKind(draft, id, { changes: value }));
          render();
        },
      },
      el(
        'option',
        { value: 'code', selected: k.changes === 'code' },
        'コードを変える',
      ),
      el(
        'option',
        {
          value: 'none',
          selected: k.changes === 'none',
          disabled: index === 0,
        },
        '報告だけ（コミット・PR を出さない）',
      ),
    );

    const idField = isSaved(k.id)
      ? field(
          'id',
          el(
            'span',
            { class: 'ke-id' },
            el('code', {}, k.id),
            el(
              'span',
              { class: 'muted' },
              `　ラベル twin:kind/${k.id} に使っているので変えられません`,
            ),
          ),
        )
      : field(
          'id',
          el('input', {
            type: 'text',
            value: k.id,
            maxlength: '40',
            'aria-label': 'id',
            oninput: (e) => {
              const value = (e.target as HTMLInputElement).value;
              const wasOpen = open.delete(id);
              change(setKindId(draft, id, value));
              id = value;
              if (wasOpen) open.add(id);
              syncBar();
            },
          }),
          KIND_ID.test(k.id)
            ? 'ラベル twin:kind/<id> に使います。半角の英小文字・数字・ハイフン'
            : '半角の英小文字・数字・ハイフンで書きます',
        );

    const details = el(
      'details',
      {
        class: 'ke-kind',
        open: open.has(k.id),
        ontoggle: () => {
          if (details.open) open.add(id);
          else open.delete(id);
        },
      },
      el(
        'summary',
        { class: 'ke-sum' },
        kindMarkOf(k),
        nameLabel,
        definitionLabel,
        el(
          'span',
          { class: 'ke-moves' },
          move(-1, '上へ', '↑'),
          move(1, '下へ', '↓'),
        ),
      ),
      el(
        'div',
        { class: 'ke-body' },
        field('呼び名', nameInput),
        idField,
        field(
          '定義',
          definition,
          '分身が、チケットをこの種類に振り分けるときに読みます',
        ),
        field(
          '絵',
          picks(
            `${id}:icon`,
            '絵',
            KIND_ICONS,
            k.icon,
            (icon) => kindMarkOf({ icon, color: k.color }),
            (icon) => ICON_LABEL[icon],
            (icon) => {
              change(updateKind(draft, id, { icon }));
              render();
            },
          ),
        ),
        field(
          '色',
          picks(
            `${id}:color`,
            '色',
            KIND_COLORS,
            k.color,
            (color) => kindMarkOf({ icon: k.icon, color }),
            (color) => COLOR_LABEL[color],
            (color) => {
              change(updateKind(draft, id, { color }));
              render();
            },
            {
              label: 'なし',
              choose: () => {
                change(updateKind(draft, id, { color: undefined }));
                render();
              },
            },
          ),
        ),
        field('変更', changes, index === 0 ? FIRST_NOTE : undefined),
        field('手順', routeEditor(k)),
        el(
          'div',
          { class: 'ke-actions' },
          el(
            'button',
            {
              type: 'button',
              class: 'danger small',
              onclick: () => void remove(id),
            },
            'この種類を消す',
          ),
        ),
      ),
    );
    return details;
  }

  function removalNote(r: Removal): HTMLElement {
    const c = r.count;
    const count =
      c.state === 'loading'
        ? 'チケットの数を調べています…'
        : c.state === 'failed'
          ? `チケットの数を調べられませんでした（${c.why}）。${REMOVED_NOTE}`
          : c.open === 0
            ? '開いているチケットはありません'
            : `開いているチケットが ${c.open} 件、この種類です。${REMOVED_NOTE}`;
    return el(
      'li',
      { class: 'ke-removed' },
      kindMarkOf(r.item.kind),
      el(
        'span',
        {},
        el('strong', {}, r.item.kind.name),
        '　',
        el('span', { class: 'muted' }, count),
      ),
      el(
        'button',
        { type: 'button', class: 'link', onclick: () => restore(r) },
        '戻す',
      ),
    );
  }

  // ---- 全体 ----

  const saveButton = el(
    'button',
    { type: 'button', onclick: () => void save() },
    '保存',
  );
  const revertButton = el(
    'button',
    {
      type: 'button',
      class: 'secondary',
      onclick: () => {
        adopt(saved);
        status = '';
        render();
      },
    },
    '変更を戻す',
  );
  const statusText = el('span', { class: 'muted', role: 'status' });

  function syncBar(): void {
    saveButton.disabled = saving || !dirty();
    revertButton.disabled = saving || !dirty();
    statusText.textContent = status;
  }

  function render(): void {
    const active = document.activeElement as HTMLElement | null;
    const warning = definitionsWarning();
    clear(
      root,
      el('h2', {}, '種類'),
      el(
        'p',
        { class: 'muted ke-intro' },
        'チケットを振り分ける種類です。先頭の種類は、種類が決まっていないチケットの受け皿で、報告だけにはできません',
      ),
      warning ? el('p', { class: 'rt-problem' }, warning) : null,
      el('div', { class: 'ke-list' }, ...draft.map(kindRow)),
      removals.length
        ? el(
            'ul',
            { class: 'ke-removals', 'aria-label': '消す種類' },
            ...removals.map(removalNote),
          )
        : null,
      errors.length
        ? el(
            'ul',
            { class: 'ke-errors', role: 'alert' },
            ...errors.map((e) => el('li', {}, e)),
          )
        : null,
      el(
        'div',
        { class: 'ke-foot' },
        el(
          'button',
          {
            type: 'button',
            class: 'secondary',
            disabled: saving,
            onclick: () => {
              const next = addKind(draft);
              change(next);
              open.add(next.at(-1)!.id);
              render();
            },
          },
          '種類を足す',
        ),
        revertButton,
        saveButton,
        statusText,
      ),
    );
    syncBar();
    // 描き直しで、触っていた欄の位置を失わない
    restoreFocus(root, active?.dataset.key ? active : undefined);
  }

  window.addEventListener('twin:settings', (e) => {
    if ((e as CustomEvent<{ on: boolean }>).detail.on) void reload();
  });
  render();
}
