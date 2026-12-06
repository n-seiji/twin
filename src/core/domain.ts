// チケットとステージ（仕様書 4、6 章）。外部に依存しない純粋な関数だけを置く。

import type { Stage } from '../shared/types';

export const STAGES: Stage[] = [
  'problem',
  'solutions',
  'selection',
  'implementation',
  'review',
  'report',
  'done',
];

export const LABEL_PREFIX = 'twin:';
export const BASE_LABEL = 'twin';
export const NEEDS_HUMAN_LABEL = 'twin:needs-human';
export const WONTDO_LABEL = 'twin:wontdo';

export const stageLabel = (stage: Stage): string => `${LABEL_PREFIX}${stage}`;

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
    description: '完了。マージ待ち',
  },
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

export function nextStage(stage: Stage): Stage {
  const i = STAGES.indexOf(stage);
  return STAGES[Math.min(i + 1, STAGES.length - 1)] as Stage;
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
