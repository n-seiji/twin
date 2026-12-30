import type { Stage } from './types';

/**
 * チケットの種類の定義（本人が definitions.yaml に書く）。種類は固定の型ではなく、ここにあるものだけ。
 * 分身は種類の `definition` を読んで、チケットを振り分ける。
 */

/** 種類の印に使える図柄。本人が選べるのはこの中だけ（画面が持つ絵の名前） */
export const KIND_ICONS = [
  'sparkle',
  'bug',
  'doc',
  'search',
  'wrench',
  'question',
  'chart',
  'box',
] as const;
export type KindIcon = (typeof KIND_ICONS)[number];

/** 種類の色の名前。省略は無彩色 */
export const KIND_COLORS = [
  'blue',
  'green',
  'red',
  'orange',
  'purple',
  'yellow',
] as const;
export type KindColor = (typeof KIND_COLORS)[number];

/** 種類の id（ラベル `twin:kind/<id>` に使う） */
export const KIND_ID = /^[a-z0-9-]+$/;

export interface KindDef {
  id: string;
  /** 画面に出す呼び名 */
  name: string;
  /** どういうチケットがこの種類か。分身が振り分けるときに読む */
  definition: string;
  icon: KindIcon;
  color?: KindColor;
  /** 既定の手順（done で終わる）。repo の WORKFLOW.md の routes.<id> で上書きできる */
  route: Stage[];
  /** none は、コードを変えず報告だけで終える種類（コミット・push・PR を出さない） */
  changes: 'code' | 'none';
}

export interface Priority {
  /** 急ぎ（urgent）とみなす条件 */
  urgent: string;
  /** 大事（important）とみなす条件 */
  important: string;
}

export interface Definitions {
  kinds: KindDef[];
  priority: Priority;
}

/** definitions.yaml の読み込みの結果。読めなかったときは、使っている定義と、画面に出す警告 */
export interface DefinitionsState {
  definitions: Definitions;
  warning?: string;
  /** 読んだファイルの版（本文のハッシュ）。画面は保存のとき、これを返して「読んだあとに変わっていないか」を確かめさせる。ファイルが無い・読めないときは無い */
  version?: string;
  /** 保存の結果だけにある。報告だけから、コードを変えるものになった種類の id（進んでいるチケットのコミット・PR 禁止が外れる） */
  becameCodeChanging?: string[];
}

/** 読んだあとにファイルが変わっていたときの、保存を断る文に必ず入れる言葉（画面が見分ける） */
export const DEFINITIONS_CHANGED = 'ファイルが変わりました';

export const DEFAULT_DEFINITIONS: Definitions = {
  kinds: [
    {
      id: 'feature',
      name: '機能',
      definition: 'ほかのどれでもないもの。迷ったらこれにする（全段階を通る）',
      icon: 'sparkle',
      color: 'blue',
      route: [
        'problem',
        'solutions',
        'selection',
        'spec',
        'implementation',
        'review',
        'report',
        'done',
      ],
      changes: 'code',
    },
    {
      id: 'bug',
      name: 'バグ',
      definition:
        '動いていた、または動くはずのものが壊れていて、あるべき振る舞いがはっきりしている。解決策・選択を省く',
      icon: 'bug',
      color: 'red',
      route: ['problem', 'implementation', 'review', 'report', 'done'],
      changes: 'code',
    },
    {
      id: 'docs',
      name: '記載の修正',
      definition:
        'README・文言・コメントなど、書いてあることの変更で、振る舞いは変わらない。課題・解決策・選択を省き、実装から始める',
      icon: 'doc',
      color: 'green',
      route: ['implementation', 'review', 'report', 'done'],
      changes: 'code',
    },
    {
      id: 'investigation',
      name: '調査',
      definition:
        '本人が調べる・比べる・説明することを求めていて、変更は求めていない。調べて報告するだけで、コードは変えない',
      icon: 'search',
      color: 'purple',
      route: ['problem', 'report', 'done'],
      changes: 'none',
    },
  ],
  priority: {
    urgent: '期限がある、止まっている人がいる、壊れていて使えない',
    important: '目標に直結する、放っておくと後で高くつく',
  },
};

export const DEFAULT_KINDS: readonly KindDef[] = DEFAULT_DEFINITIONS.kinds;

export const findKind = (
  kinds: readonly KindDef[],
  id: string | undefined,
): KindDef | undefined =>
  id === undefined ? undefined : kinds.find((k) => k.id === id);

/** 画面に出す種類の名前。定義に無い id は id のまま */
export const kindName = (
  kinds: readonly KindDef[],
  id: string | undefined,
): string => findKind(kinds, id)?.name ?? id ?? '';

/** コードを変えず報告だけで終える種類か（changes: none） */
export const reportsOnly = (
  kinds: readonly KindDef[],
  id: string | undefined,
): boolean => findKind(kinds, id)?.changes === 'none';
