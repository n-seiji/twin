import {
  DEFINITIONS_CHANGED,
  KIND_COLORS,
  KIND_ICONS,
  KIND_ID,
  type KindColor,
  type KindDef,
  type KindIcon,
} from '../shared/definitions';
import { CORE_STOPPED, STAGE_LABEL, type Stage } from '../shared/types';
import { clear, el, errorText, restoreFocus } from './dom';
import {
  STAGE_ORDER,
  addKind,
  becomingCodeChanging,
  canMoveKind,
  explainSaveError,
  idProblem,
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
  currentVersion,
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

const NOW_CODE_NOTE =
  '次の実行から、このチケットでもコミットや PR を出せるようになります';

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
  /** 下書きのもとにしたファイルの版。保存で core に返し、読んだあとに手で直されていたら断ってもらう */
  let baseVersion = currentVersion();
  /** 同じ版の優先度の基準。別の版のものを返すと、種類の保存で書き換えてしまう */
  let basePriority = currentPriority();
  let draft: KindDef[] = [...saved];
  let removals: Removal[] = [];
  let errors: string[] = [];
  let status = '';
  let notice = '';
  let stale = false;
  let saving = false;
  let stoppedMessage = '';
  const open = new Set<string>();
  /** 報告だけからコードを変えるものにした、保存済みの種類の、開いているチケットの数 */
  const codeCounts = new Map<string, Count>();
  /** 使えない id を入力されたとき、その入力（下書きの id は変えないので、入力欄に残す分）。キーは下書きの id */
  const rejectedIds = new Map<string, string>();

  const dirty = () => !sameKinds(draft, saved);
  const isSaved = (id: string) => saved.some((k) => k.id === id);
  /** 新しい種類の id にできないもの: 保存してある種類と、消す予定の種類 */
  const reservedIds = (): string[] => [
    ...saved.map((k) => k.id),
    ...removals.map((r) => r.item.kind.id),
  ];
  const change = (next: KindDef[]) => {
    draft = next;
    status = '';
    notice = '';
  };

  function adopt(kinds: readonly KindDef[]): void {
    saved = kinds;
    draft = [...kinds];
    removals = [];
    errors = [];
    codeCounts.clear();
    rejectedIds.clear();
  }

  function adoptCurrent(): void {
    baseVersion = currentVersion();
    basePriority = currentPriority();
    adopt(currentKinds());
  }

  async function reload(): Promise<void> {
    await loadDefinitions();
    // 書きかけの変更は、読み直しで失わない（版も、下書きのもとにしたままにする）
    if (!dirty() && !saving) adoptCurrent();
    render();
  }

  /** ファイルが変わっていたとき、下書きを捨てて、いまのファイルを読み直す */
  async function discardAndReload(): Promise<void> {
    const discarded = draft;
    await loadDefinitions();
    // 読めなかったとき（警告つきで前の定義が返る）と、待つ間に続きを書いたときは、下書きを捨てない
    if (definitionsWarning() || draft !== discarded || saving) return render();
    adoptCurrent();
    stale = false;
    status = '';
    render();
  }

  /** 報告だけをコードを変えるものにしたとき、その種類の開いているチケットの数を調べる */
  async function countOpen(id: string): Promise<void> {
    const count: Count = { state: 'loading' };
    codeCounts.set(id, count);
    render();
    let result: Count;
    try {
      const tickets = await window.twin.listTickets();
      result = { state: 'known', open: openTicketCount(tickets, id) };
    } catch (error) {
      result = { state: 'failed', why: errorText(error) };
    }
    // 調べている間に切り替え直されていたら、古い答えは捨てる
    if (codeCounts.get(id) === count) codeCounts.set(id, result);
    render();
  }

  async function remove(id: string): Promise<void> {
    const { rest, removed } = removeKind(draft, id);
    change(rest);
    open.delete(id);
    rejectedIds.delete(id);
    codeCounts.delete(id);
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
    if (!canSave()) return;
    const active = document.activeElement as HTMLElement | null;
    const focused =
      active?.dataset.key && root.contains(active) ? active : undefined;
    saving = true;
    errors = [];
    notice = '';
    status = '保存しています…';
    render();
    try {
      const next = await window.twin.saveDefinitions(
        { kinds: draft, priority: basePriority },
        baseVersion,
      );
      setDefinitions(next);
      adoptCurrent();
      stale = false;
      status = '保存しました';
      const names = (next.becameCodeChanging ?? []).map(
        (id) => next.definitions.kinds.find((k) => k.id === id)?.name ?? id,
      );
      if (names.length)
        notice = `報告だけだった ${names.map((n) => `「${n}」`).join('')} が、コードを変える種類になりました。この種類で進んでいるチケットも、次の実行からコミットや PR を出せるようになります`;
      // 手順の表とチケットの一覧は、新しい定義で描き直す
      window.dispatchEvent(new CustomEvent('twin:config'));
    } catch (error) {
      const message = errorText(error);
      if (message.endsWith(CORE_STOPPED)) {
        stoppedMessage = message;
        stale = false;
        return;
      }
      stale = message.includes(DEFINITIONS_CHANGED);
      errors = stale ? [] : explainSaveError(message, draft);
      status = '';
    } finally {
      saving = false;
      render();
      if (document.activeElement === document.body && focused)
        restoreFocus(root, focused);
    }
  }

  // ---- 部品 ----

  const field = (
    label: string,
    control: HTMLElement,
    hint?: string | HTMLElement,
  ) =>
    el(
      'div',
      { class: 'ke-field' },
      el('span', { class: 'ke-label' }, label),
      el('div', { class: 'ke-control' }, control),
      typeof hint === 'string'
        ? el('p', { class: 'muted ke-hint' }, hint)
        : (hint ?? null),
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

  /** 手順。チケットと同じ線と段階で、段階を押して通る・通らないを切り替える */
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
        el('span', { class: 'rt-kind' }, '通る段階'),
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
          onclick: () => {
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
      'data-key': `${k.id}:name`,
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
        'data-key': `${k.id}:definition`,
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
          // 保存してある報告だけの種類をコードを変えるものにするなら、進んでいるチケットへの影響を先に見せる
          if (becomingCodeChanging(saved, draft).includes(id))
            void countOpen(id);
          else codeCounts.delete(id);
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

    const idHint = el('p', { class: 'muted ke-hint', 'aria-live': 'polite' });
    const showIdHint = (problem: string | undefined, current: string) => {
      idHint.classList.toggle('ke-bad', problem !== undefined);
      idHint.textContent =
        problem ??
        (KIND_ID.test(current)
          ? 'Issue の種類の目印に使います。半角の英小文字・数字・ハイフン'
          : '半角の英小文字・数字・ハイフンで書きます');
    };
    const rejected = rejectedIds.get(k.id);
    showIdHint(
      rejected === undefined
        ? undefined
        : idProblem(draft, k.id, rejected, reservedIds()),
      rejected ?? k.id,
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
              `　Issue の種類の目印に使っているので変えられません`,
            ),
          ),
        )
      : field(
          'id',
          el('input', {
            type: 'text',
            value: rejected ?? k.id,
            maxlength: '40',
            'aria-label': 'id',
            'data-key': `${k.id}:id`,
            'aria-invalid': String(rejected !== undefined),
            oninput: (e) => {
              const input = e.target as HTMLInputElement;
              const value = input.value;
              const problem = idProblem(draft, id, value, reservedIds());
              showIdHint(problem, value);
              input.setAttribute('aria-invalid', String(problem !== undefined));
              if (problem) {
                // 下書きの id は変えない。保存は、使える id になるまで止める
                rejectedIds.set(id, value);
                return syncBar();
              }
              rejectedIds.delete(id);
              const wasOpen = open.delete(id);
              change(setKindId(draft, id, value, reservedIds()));
              id = value;
              input.dataset.key = id + ':id';
              nameInput.dataset.key = id + ':name';
              definition.dataset.key = id + ':definition';
              if (wasOpen) open.add(id);
              syncBar();
            },
          }),
          idHint,
        );

    const codeCount = codeCounts.get(k.id);
    const codeNote =
      becomingCodeChanging(saved, draft).includes(k.id) && codeCount
        ? el(
            'p',
            { class: 'muted ke-hint', role: 'status' },
            `${
              codeCount.state === 'loading'
                ? 'チケットの数を調べています…'
                : codeCount.state === 'failed'
                  ? `チケットの数を調べられませんでした（${codeCount.why}）`
                  : codeCount.open === 0
                    ? '開いているチケットはありません'
                    : `開いているチケットが ${codeCount.open} 件、この種類です`
            }。${NOW_CODE_NOTE}`,
          )
        : undefined;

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
        { class: 'ke-sum', 'data-key': `${k.id}:summary` },
        kindMarkOf(k),
        nameLabel,
        definitionLabel,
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
        field(
          '変更',
          changes,
          codeNote ?? (index === 0 ? FIRST_NOTE : undefined),
        ),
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
    // 並べ替えのボタンは summary の外に置く（summary の中のボタンは、読み上げと操作が混ざる）
    return el(
      'div',
      { class: 'ke-item' },
      details,
      el(
        'span',
        { class: 'ke-moves' },
        move(-1, '上へ', '↑'),
        move(1, '下へ', '↓'),
      ),
    );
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
    { type: 'button', 'data-key': 'save', onclick: () => void save() },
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
  const dirtyNote = el('span', { class: 'ke-dirty', role: 'status' });

  const canSave = () =>
    !stoppedMessage && !saving && dirty() && rejectedIds.size === 0;
  function syncBar(): void {
    saveButton.setAttribute('aria-disabled', String(!canSave()));
    revertButton.disabled = saving || !dirty();
    statusText.textContent = stoppedMessage || status;
    dirtyNote.textContent = dirty() ? '保存していない変更があります' : '';
  }

  function render(): void {
    const active = document.activeElement as HTMLElement | null;
    const inside = active?.dataset.key && root.contains(active);
    const warning = definitionsWarning();
    clear(
      root,
      el('div', { class: 'ke-head' }, el('h2', {}, '種類'), dirtyNote),
      el(
        'p',
        { class: 'muted ke-intro' },
        'チケットを振り分ける種類です。先頭の種類は、種類が決まっていないチケットの受け皿で、報告だけにはできません',
      ),
      warning ? el('p', { class: 'rt-problem' }, warning) : null,
      el(
        'fieldset',
        { class: 'ke-fields', disabled: saving },
        el('div', { class: 'ke-list' }, ...draft.map(kindRow)),
        removals.length
          ? el(
              'ul',
              { class: 'ke-removals', 'aria-label': '消す種類' },
              ...removals.map(removalNote),
            )
          : null,
      ),
      stale
        ? el(
            'div',
            { class: 'ke-errors', role: 'alert' },
            el('p', {}, 'ファイルが変わりました。読み直してから直してください'),
            el(
              'button',
              {
                type: 'button',
                class: 'secondary small',
                disabled: saving,
                onclick: () => void discardAndReload(),
              },
              '読み直す',
            ),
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
              const next = addKind(draft, reservedIds());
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
      notice
        ? el('p', { class: 'muted ke-hint', role: 'status' }, notice)
        : null,
    );
    syncBar();
    // 描き直しで、触っていた欄の位置を失わない
    restoreFocus(root, inside ? active : undefined);
  }

  window.addEventListener('twin:settings', (e) => {
    if ((e as CustomEvent<{ on: boolean }>).detail.on) void reload();
  });
  render();
}
