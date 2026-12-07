// チケットとステージ（仕様書 4、6 章）。外部に依存しない純粋な関数だけを置く。

import { TICKET_KINDS, type Stage, type TicketKind } from '../shared/types';

export const STAGES: Stage[] = [
  'problem',
  'solutions',
  'selection',
  'implementation',
  'review',
  'report',
  'done',
];

export type Routes = Record<TicketKind, Stage[]>;

/**
 * 種類ごとの手順。実装があれば必ずレビューも通る（validateRoute）。
 * 新しいステージは足さない。既存のステージを並べ替えず、省くだけ
 */
export const DEFAULT_ROUTES: Routes = {
  feature: [...STAGES],
  bug: ['problem', 'implementation', 'review', 'report', 'done'],
  docs: ['implementation', 'review', 'report', 'done'],
  investigation: ['problem', 'report', 'done'],
};

/** 手順の決まり（validateRoute が守らせるもの）。「分身に聞く」が、モデルに決まりを伝えるのにも使う */
export const ROUTE_RULES = {
  endsWithDone: '手順は done で終わります',
  order: `ステージは ${STAGES.join(' → ')} の順に並べます`,
  implementationNeedsReview: 'implementation を含む手順には review も要ります',
} as const;

/** WORKFLOW.md の routes は done を省いてよい（自動で付く）。parseWorkflow と提案の検証で同じ扱いにする */
export const withDone = (route: Stage[]): Stage[] =>
  route.at(-1) === 'done' ? route : [...route, 'done'];

/** 手順の決まりを守っていなければ throw する。WORKFLOW.md の上書きにも使う */
export function validateRoute(route: Stage[]): void {
  const unknown = route.find((s) => !STAGES.includes(s));
  if (unknown) throw new Error(`未知のステージ: ${String(unknown)}`);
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

for (const route of Object.values(DEFAULT_ROUTES)) validateRoute(route);

export const LABEL_PREFIX = 'twin:';
export const BASE_LABEL = 'twin';
export const NEEDS_HUMAN_LABEL = 'twin:needs-human';
export const WONTDO_LABEL = 'twin:wontdo';

export const stageLabel = (stage: Stage): string => `${LABEL_PREFIX}${stage}`;
const KIND_PREFIX = `${LABEL_PREFIX}kind/`;
export const kindLabel = (kind: TicketKind): string => `${KIND_PREFIX}${kind}`;

const KIND_DESCRIPTION: Record<TicketKind, string> = {
  feature: '機能（全ステージを通る）',
  bug: 'バグ（② ③ を省く）',
  docs: '記載の修正（① ② ③ を省く）',
  investigation: '調査（調べて報告するだけ。変更しない）',
};

/** 分身が使うラベルと色・説明（無ければ作る） */
export const LABEL_DEFS: {
  name: string;
  color: string;
  description: string;
}[] = [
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
  ...TICKET_KINDS.map((kind) => ({
    name: kindLabel(kind),
    color: 'e4e669',
    description: `種類: ${KIND_DESCRIPTION[kind]}`,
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

export function kindFromLabels(labels: string[]): TicketKind | undefined {
  return TICKET_KINDS.find((k) => labels.includes(kindLabel(k)));
}

/** 種類のラベルは同時に 1 つだけ。ステージのラベルなど他は残す */
export function labelsForKind(labels: string[], kind: TicketKind): string[] {
  const kindLabels = new Set(TICKET_KINDS.map(kindLabel));
  return [...labels.filter((l) => !kindLabels.has(l)), kindLabel(kind)];
}

/** 種類が未判定のチケットは機能の手順（導入前のチケットもこれで今までどおり進む） */
export const routeFor = (
  kind: TicketKind | undefined,
  routes: Routes = DEFAULT_ROUTES,
): Stage[] => routes[kind ?? 'feature'];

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

const WIDEN_ORDER: TicketKind[] = ['docs', 'bug', 'feature'];

/**
 * 手順に無いステージ to へ戻るとき、to を含む最小の手順の種類（docs → bug → feature の順に最初に含むもの）。
 * 今の手順が to を含むなら undefined（広げない）。調査は変更を伴わないので、広げるなら機能へ
 */
export function widenKind(
  kind: TicketKind | undefined,
  to: Stage,
  routes: Routes = DEFAULT_ROUTES,
): TicketKind | undefined {
  if (routeFor(kind, routes).includes(to)) return undefined;
  const candidates: TicketKind[] =
    kind === 'investigation' ? ['feature'] : WIDEN_ORDER;
  return candidates.find((k) => routes[k].includes(to));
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
