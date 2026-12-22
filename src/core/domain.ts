// チケットとステージ（仕様書 4、6 章）。外部に依存しない純粋な関数だけを置く。

import {
  DEFAULT_KINDS,
  reportsOnly,
  type KindDef,
} from '../shared/definitions';
import type { Stage, TicketKind } from '../shared/types';

export const STAGES: Stage[] = [
  'problem',
  'solutions',
  'selection',
  'spec',
  'implementation',
  'review',
  'report',
  'done',
];

/** 種類の id ごとの手順 */
export type Routes = Record<TicketKind, Stage[]>;

export const routesOf = (kinds: readonly KindDef[]): Routes =>
  Object.fromEntries(kinds.map((k) => [k.id, [...k.route]]));

/**
 * 種類ごとの既定の手順は definitions.yaml の route（初回に作られる既定は shared/definitions.ts）。
 * 実装があれば必ずレビューも通る（validateRoute）。段階の順序は固定で、手順は省くだけ（spec を足したのは、承認を ③ の AI レビューと混ぜず独立した段階にするため）
 */
export const DEFAULT_ROUTES: Routes = routesOf(DEFAULT_KINDS);

/** 手順の決まり（validateRoute が守らせるもの）。「分身に聞く」が、モデルに決まりを伝えるのにも使う */
export const ROUTE_RULES = {
  endsWithDone: '手順は done で終わります',
  order: `段階は ${STAGES.join(' → ')} の順に並べます`,
  implementationNeedsReview: 'implementation を含む手順には review も要ります',
} as const;

/** WORKFLOW.md の routes は done を省いてよい（自動で付く）。parseWorkflow と提案の検証で同じ扱いにする */
export const withDone = (route: Stage[]): Stage[] =>
  route.at(-1) === 'done' ? route : [...route, 'done'];

/** 手順の決まりを守っていなければ throw する。WORKFLOW.md の上書きにも使う */
export function validateRoute(route: Stage[]): void {
  const unknown = route.find((s) => !STAGES.includes(s));
  if (unknown) throw new Error(`未知の段階: ${String(unknown)}`);
  if (route.at(-1) !== 'done') throw new Error(ROUTE_RULES.endsWithDone);
  if (
    route.some(
      (s, i) => i > 0 && STAGES.indexOf(route[i - 1]!) >= STAGES.indexOf(s),
    )
  )
    throw new Error(ROUTE_RULES.order);
  if (route.includes('implementation') && !route.includes('review'))
    throw new Error(ROUTE_RULES.implementationNeedsReview);
}

export const LABEL_PREFIX = 'twin:';
export const BASE_LABEL = 'twin';
export const NEEDS_HUMAN_LABEL = 'twin:needs-human';
export const WONTDO_LABEL = 'twin:wontdo';

export const stageLabel = (stage: Stage): string => `${LABEL_PREFIX}${stage}`;
export const KIND_LABEL_PREFIX = `${LABEL_PREFIX}kind/`;
export const kindLabel = (kind: TicketKind): string =>
  `${KIND_LABEL_PREFIX}${kind}`;

/** GitHub のラベルの説明の上限 */
const LABEL_DESCRIPTION_MAX = 100;

export interface LabelDef {
  name: string;
  color: string;
  description: string;
}

/** 分身が使うラベルと色・説明（無ければ作る）。種類のラベルは定義から */
export const labelDefs = (kinds: readonly KindDef[]): LabelDef[] => [
  {
    name: BASE_LABEL,
    color: '5b6ee1',
    description: '分身（twin）が扱うチケット',
  },
  {
    name: stageLabel('problem'),
    color: 'c5def5',
    description: '① 課題の深掘り中',
  },
  {
    name: stageLabel('solutions'),
    color: 'c5def5',
    description: '② 解決策の検討中',
  },
  {
    name: stageLabel('selection'),
    color: 'c5def5',
    description: '③ 選択（AI レビュー）中',
  },
  {
    name: stageLabel('spec'),
    color: 'c5def5',
    description: '仕様（受け入れ基準とタスク）の作成・承認中',
  },
  {
    name: stageLabel('implementation'),
    color: 'bfd4f2',
    description: '④ 実装中',
  },
  { name: stageLabel('review'), color: 'bfd4f2', description: '⑤ レビュー中' },
  { name: stageLabel('report'), color: 'bfd4f2', description: '⑥ 結果共有中' },
  {
    name: stageLabel('done'),
    color: '0e8a16',
    description: '完了',
  },
  ...kinds.map((k) => ({
    name: kindLabel(k.id),
    color: 'e4e669',
    // 定義の文は本人の私的な文（Issue を見られる人にも見える GitHub のラベルには出さない）。名前だけ
    description: `種類: ${k.name}`.slice(0, LABEL_DESCRIPTION_MAX),
  })),
  { name: NEEDS_HUMAN_LABEL, color: 'd93f0b', description: '本人の判断待ち' },
  { name: WONTDO_LABEL, color: 'cccccc', description: 'やらないと結論した' },
];

/** ラベルからステージを求める。ステージのラベルが無ければ problem（未着手） */
export function stageFromLabels(labels: string[]): Stage {
  for (const stage of [...STAGES].reverse()) {
    if (labels.includes(stageLabel(stage))) return stage;
  }
  return 'problem';
}

/** ステージを変えたあとのラベル。ステージのラベルは同時に 1 つだけ（6.1） */
export function labelsForStage(labels: string[], stage: Stage): string[] {
  const stageLabels = new Set(STAGES.map(stageLabel));
  const rest = labels.filter((l) => !stageLabels.has(l));
  if (!rest.includes(BASE_LABEL)) rest.unshift(BASE_LABEL);
  return [...rest, stageLabel(stage)];
}

export const hasStageLabel = (labels: string[]): boolean =>
  STAGES.some((s) => labels.includes(stageLabel(s)));

/** 定義にある種類のラベルだけを種類とみなす。消された種類のラベルは、未判定と同じ（振り分けをやり直す） */
export function kindFromLabels(
  labels: string[],
  kinds: readonly KindDef[] = DEFAULT_KINDS,
): TicketKind | undefined {
  return kinds.find((k) => labels.includes(kindLabel(k.id)))?.id;
}

/** 種類のラベルは同時に 1 つだけ（消された種類のラベルも外す）。ステージのラベルなど他は残す */
export function labelsForKind(labels: string[], kind: TicketKind): string[] {
  return [
    ...labels.filter((l) => !l.startsWith(KIND_LABEL_PREFIX)),
    kindLabel(kind),
  ];
}

/** 定義の先頭の種類の id。種類が未判定のチケットの手順の元（id は数字だけにできないので、並びは定義の順のまま） */
export const firstKindId = (routes: Routes): string | undefined =>
  Object.keys(routes)[0];

/** 手順の持ち物だけを読む（種類の id が constructor などでも、Object のプロパティを手順と取り違えない） */
export const ownRoute = (routes: Routes, kind: string): Stage[] | undefined =>
  Object.hasOwn(routes, kind) ? routes[kind] : undefined;

/**
 * 種類が未判定、または手順に無い種類のチケットは、定義の先頭の種類（既定では機能）の手順で進める。
 * 導入前のチケットも、これまでの機能の手順で今までどおり進む
 */
export const routeFor = (
  kind: TicketKind | undefined,
  routes: Routes = DEFAULT_ROUTES,
): Stage[] => {
  const own = kind === undefined ? undefined : ownRoute(routes, kind);
  if (own) return own;
  const first = firstKindId(routes);
  return first ? (routes[first] as Stage[]) : [...STAGES];
};

/** 手順に無いステージ（done は除く） */
export const skippedStages = (route: Stage[]): Stage[] =>
  STAGES.filter((s) => s !== 'done' && !route.includes(s));

/**
 * 手順の中で次のステージ。手順に無いステージ（種類を変えたあとなど）にいるときは、順序で後ろの最初の手順のステージ
 */
export function nextStage(stage: Stage, route: Stage[]): Stage {
  const i = route.indexOf(stage);
  if (i >= 0) return route[Math.min(i + 1, route.length - 1)] as Stage;
  const at = STAGES.indexOf(stage);
  return route.find((s) => STAGES.indexOf(s) > at) ?? 'done';
}

/**
 * 手順に無いステージ to へ戻るとき、to を含む最小の手順の種類（コードを変える種類のうち、手順が短い順に最初に含むもの）。
 * 今の手順が to を含むなら undefined（広げない）。報告だけの種類（changes: none）は変更を伴わないので、広げるなら手順がいちばん長い種類へ
 */
export function widenKind(
  kind: TicketKind | undefined,
  to: Stage,
  routes: Routes = DEFAULT_ROUTES,
  kinds: readonly KindDef[] = DEFAULT_KINDS,
): TicketKind | undefined {
  if (routeFor(kind, routes).includes(to)) return undefined;
  const candidates = kinds
    .filter((k) => k.changes !== 'none' && ownRoute(routes, k.id)?.includes(to))
    .sort(
      (a, b) =>
        (ownRoute(routes, a.id) as Stage[]).length -
        (ownRoute(routes, b.id) as Stage[]).length,
    );
  return (reportsOnly(kinds, kind) ? candidates.at(-1) : candidates[0])?.id;
}

export interface TicketRef {
  repo: string; // owner/repo
  number: number;
}

/** `owner/repo#12` や Issue の URL を読む */
export function parseTicketId(text: string): TicketRef | undefined {
  const trimmed = text.trim();
  const short = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(trimmed);
  if (short) return { repo: short[1] as string, number: Number(short[2]) };
  const url = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)/.exec(
    trimmed,
  );
  if (url) return { repo: url[1] as string, number: Number(url[2]) };
  return undefined;
}

export const ticketId = (ref: TicketRef): string => `${ref.repo}#${ref.number}`;

/** 作業ブランチの名前（8.1）。`twin/<repo>-<number>` */
export function branchName(ref: TicketRef, prefix = 'twin/'): string {
  const repoName = ref.repo.split('/')[1] ?? ref.repo;
  return `${prefix}${repoName}-${ref.number}`;
}

/** 分身が書いたコメントの印（18 章） */
export function marker(
  kind: string,
  attrs: Record<string, string | number | undefined>,
): string {
  const parts = Object.entries(attrs)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${String(v).replace(/\s+/g, '_')}`);
  return `<!-- twin:${kind}${parts.length ? ' ' + parts.join(' ') : ''} -->`;
}

/** コメントから分身の印を読む。印は 1 行目だけ（引用や本文中に書かれたものは印にしない） */
export function parseMarker(
  body: string,
): { kind: string; attrs: Record<string, string> } | undefined {
  const m = /^<!-- twin:([\w-]+)((?:[ \t]+[\w-]+=\S+)*)[ \t]*-->/.exec(
    body.split('\n', 1)[0] ?? '',
  );
  if (!m) return undefined;
  const attrs: Record<string, string> = {};
  for (const pair of (m[2] ?? '').trim().split(/\s+/).filter(Boolean)) {
    const eq = pair.indexOf('=');
    attrs[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return { kind: m[1] as string, attrs };
}

/**
 * ブランチ名は repo 名と番号だけなので、同名の別 repo（acme/app#1 と me/app#1）の PR も引っかかる。
 * チケットと同じ repo の PR は対象、別の repo の PR は本文かタイトルが `owner/repo#N` でこのチケットを参照しているときだけ対象。
 * 別 repo の `#N` はその repo 自身の Issue を指すので数えない
 */
export function belongsToTicket(
  pr: { repo: string; title: string; body: string },
  ref: TicketRef,
): boolean {
  if (pr.repo === ref.repo) return true;
  const escaped = ref.repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const reference = new RegExp(`(?<![\\w./-])${escaped}#${ref.number}(?!\\d)`);
  return reference.test(`${pr.title}\n${pr.body}`);
}

/** 公開リポジトリでは他人も Issue を立てられ、本文は後から書き換えられるので、本人の Issue だけを扱う */
export const NOT_OWNER_ISSUE =
  'この Issue は本人以外が作成したものなので、分身は扱いません（本文を後から書き換えられるため）。内容を写した Issue を本人が作り直してください';
