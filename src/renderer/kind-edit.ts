import type { KindDef } from '../shared/definitions';
import type { Stage, Ticket } from '../shared/types';

/**
 * 「手順と任せ方」の種類の編集。画面の下書き（KindDef の一覧）を、元を書き換えずに新しい一覧へ変える純粋な関数だけを置く。
 * 検証は core（parseDefinitions）が持つので、ここは決まりを重ねて持たない。
 * 例外は、画面の操作が決まりに触れる所（実装とレビュー、報告だけと実装、先頭）だけで、押したあとで誤りにならないよう揃える
 */

/** 手順で選べる段階（完了は必ず通るので、選ばせない） */
export const STAGE_ORDER: readonly Stage[] = [
  'problem',
  'solutions',
  'selection',
  'spec',
  'implementation',
  'review',
  'report',
  'done',
];

const NEW_ID = 'new-kind';

/**
 * 末尾に足す、コードを変える種類。id は下書きにあるものとも、reserved（保存してある種類と、消す予定の種類）とも重ならない。
 * 定義は本人が書く（空のままだと保存で断られる）
 */
export function addKind(
  kinds: readonly KindDef[],
  reserved: Iterable<string> = [],
): KindDef[] {
  const taken = new Set([...kinds.map((k) => k.id), ...reserved]);
  let id = NEW_ID;
  for (let n = 2; taken.has(id); n += 1) id = `${NEW_ID}-${n}`;
  return [
    ...kinds,
    {
      id,
      name: '新しい種類',
      definition: '',
      icon: 'box',
      route: ['problem', 'implementation', 'review', 'report', 'done'],
      changes: 'code',
    },
  ];
}

export type KindPatch = Partial<Omit<KindDef, 'id'>>;

/** その id の種類の値を変える。報告だけにすると、変更を作る実装は手順から外す（core が断る組み合わせなので） */
export function updateKind(
  kinds: readonly KindDef[],
  id: string,
  patch: KindPatch,
): KindDef[] {
  return kinds.map((k) => {
    if (k.id !== id) return k;
    const next: KindDef = { ...k, ...patch };
    if (next.color === undefined) delete next.color;
    if (next.changes === 'none' && next.route.includes('implementation'))
      next.route = next.route.filter((s) => s !== 'implementation');
    return next;
  });
}

/**
 * 手順の段階の入り切り。手順は常に段階の順に並べ、完了で終える。
 * 実装を足すとレビューも付き、レビューを外すと実装も外れる（実装があればレビューも要る）
 */
export function toggleStage(route: readonly Stage[], stage: Stage): Stage[] {
  if (stage === 'done') return [...route];
  const on = new Set(route);
  if (on.has(stage)) {
    on.delete(stage);
    if (stage === 'review') on.delete('implementation');
  } else {
    on.add(stage);
    if (stage === 'implementation') on.add('review');
  }
  on.add('done');
  return STAGE_ORDER.filter((s) => on.has(s));
}

/** 先頭の種類は報告だけにできない（種類が決まっていないチケットの受け皿）ので、そこへは動かさない */
export const canMoveKind = (
  kinds: readonly KindDef[],
  id: string,
  delta: -1 | 1,
): boolean => {
  const at = kinds.findIndex((k) => k.id === id);
  const to = at + delta;
  if (at < 0 || to < 0 || to >= kinds.length) return false;
  const first =
    to === 0 ? kinds[at] : delta === 1 && at === 0 ? kinds[to] : undefined;
  return first?.changes !== 'none';
};

export function moveKind(
  kinds: readonly KindDef[],
  id: string,
  delta: -1 | 1,
): KindDef[] {
  if (!canMoveKind(kinds, id, delta)) return [...kinds];
  const at = kinds.findIndex((k) => k.id === id);
  const next = [...kinds];
  [next[at], next[at + delta]] = [next[at + delta]!, next[at]!];
  return next;
}

export interface RemovedKind {
  kind: KindDef;
  at: number;
}

export function removeKind(
  kinds: readonly KindDef[],
  id: string,
): { rest: KindDef[]; removed: RemovedKind } {
  const at = kinds.findIndex((k) => k.id === id);
  if (at < 0) throw new Error(`知らない種類です: ${id}`);
  return {
    rest: kinds.filter((_, i) => i !== at),
    removed: { kind: kinds[at]!, at },
  };
}

/**
 * 新しい種類の id にできない理由。無ければ undefined。
 * 保存してある種類や消す予定の種類の id は、使えない。同じ id で足し直すと、報告だけだった種類が
 * コードを変える種類として戻り、進んでいるチケットの「種類が消えた」扱いも、コミット・PR の禁止も効かなくなる
 */
export function idProblem(
  kinds: readonly KindDef[],
  id: string,
  next: string,
  reserved: Iterable<string>,
): string | undefined {
  if (next === id) return undefined;
  if (new Set(reserved).has(next))
    return `${next} は、保存してある種類（または消す種類）の id なので使えません`;
  if (kinds.some((k) => k.id === next))
    return `${next} は、ほかの種類が使っているので使えません`;
  return undefined;
}

/** まだ保存していない種類の id を付け替える（保存した種類の id はラベルに使われているので、画面から変えさせない）。使えない id なら、そのままの一覧を返す */
export const setKindId = (
  kinds: readonly KindDef[],
  id: string,
  next: string,
  reserved: Iterable<string>,
): KindDef[] =>
  idProblem(kinds, id, next, reserved)
    ? [...kinds]
    : kinds.map((k) => (k.id === id ? { ...k, id: next } : k));

/** 保存してある報告だけの種類のうち、下書きでコードを変えるものになっている種類の id */
export const becomingCodeChanging = (
  saved: readonly KindDef[],
  draft: readonly KindDef[],
): string[] =>
  saved
    .filter(
      (s) =>
        s.changes === 'none' &&
        draft.some((d) => d.id === s.id && d.changes === 'code'),
    )
    .map((s) => s.id);

/** 2 つの一覧が同じ内容か（キーの順や、色の有無の持ち方によらない） */
export const sameKinds = (
  a: readonly KindDef[],
  b: readonly KindDef[],
): boolean =>
  a.length === b.length &&
  a.every((x, i) => {
    const y = b[i]!;
    return (
      x.id === y.id &&
      x.name === y.name &&
      x.definition === y.definition &&
      x.icon === y.icon &&
      (x.color ?? null) === (y.color ?? null) &&
      x.changes === y.changes &&
      x.route.join() === y.route.join()
    );
  });

/** 消した種類を、消す前の位置へ戻す */
export function restoreKind(
  kinds: readonly KindDef[],
  removed: RemovedKind,
): KindDef[] {
  const next = [...kinds];
  next.splice(Math.min(removed.at, next.length), 0, removed.kind);
  return next;
}

/** その種類の、開いているチケットの数（消すときに見せる） */
export const openTicketCount = (
  tickets: readonly Pick<Ticket, 'kind' | 'state'>[],
  id: string,
): number => tickets.filter((t) => t.state === 'open' && t.kind === id).length;

const FIELD_LABEL: Record<string, string> = {
  id: 'id',
  name: '呼び名',
  definition: '定義',
  icon: '絵',
  color: '色',
  changes: '変更',
  route: '手順',
};

/**
 * 保存が断られた理由（core の文）を、本人の言葉で 1 件ずつに分ける。
 * 「kinds[1].definition」のような場所は、下書きでの種類の名前と項目の呼び名にする
 */
export function explainSaveError(
  message: string,
  draft: readonly KindDef[],
): string[] {
  const lines = message
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const items = lines.some((l) => l.startsWith('- '))
    ? lines.filter((l) => l.startsWith('- ')).map((l) => l.slice(2))
    : lines
        .map((l) => l.replace(/^定義に誤りがあります:\s*/, ''))
        .filter(Boolean);
  return items.map((item) =>
    item.replace(
      /kinds\[(\d+)\](?:\.(\w+))?/g,
      (_, n: string, field?: string) => {
        const i = Number(n);
        const name = draft[i]?.name.trim() || `${i + 1} 番目の種類`;
        return `「${name}」${field ? `の ${FIELD_LABEL[field] ?? field}` : ''}`;
      },
    ),
  );
}
