import { DEFAULT_KINDS, findKind, type KindDef } from '../shared/definitions';
import type { Stage, TicketKind } from '../shared/types';
import type { RawProposal } from '../shared/route-change';
import { routeEquals } from '../shared/route-change';
import { ownRoute, validateRoute, withDone, type Routes } from './domain';

/**
 * 「分身に聞く」が出した手順の変更の提案を、カードにしてよいか決める（純粋な関数）。
 * モデルの文は信じない。repo・種類・ステージが本体の知っているものか、手順の決まり（domain.ts の validateRoute。
 * WORKFLOW.md の routes を読むときと同じもの）を守るか、本体が実際に動かせる手順か（done だけでない、調査に実装を入れない）、
 * いまの手順と違うかを確かめる。
 * 使えなければ、本人に見せる理由を返す
 */

/** 変更を作らない種類（changes: none）は、コミット・push・PR を出さない決まりで動く（orchestrator の noDelivery、guard の delivery）。実装は、そのどれかをするステージ */
export const reportOnlyNoImplementation = (name: string): string =>
  `${name}は変更を届けない（コミット、push、PR を出さない）決まりで動くので、実装（④）は入れられません。コードを書く手順にしたいときは、変更を作る種類にしてください`;
export const NEEDS_A_STAGE = 'done のほかに、実行するステージが 1 つは要ります';

export type ProposalCheck =
  | {
      ok: true;
      repo: string;
      kind: TicketKind;
      before: Stage[];
      after: Stage[];
    }
  | { ok: false; reason: string };

export function validateProposal(
  raw: RawProposal,
  /** 設定の repos */
  repos: readonly string[],
  /** repo ごとの、いまの手順（読めなかった repo は入れない） */
  current: ReadonlyMap<string, Routes>,
  /** いま定義されている種類（definitions.yaml） */
  kinds: readonly KindDef[] = DEFAULT_KINDS,
): ProposalCheck {
  if (!repos.includes(raw.repo))
    return { ok: false, reason: `${raw.repo} は設定の repos にありません` };
  const routes = current.get(raw.repo);
  if (!routes)
    return {
      ok: false,
      reason: `${raw.repo} のいまの手順を読めていないので、変えられません`,
    };
  const def = findKind(kinds, raw.kind);
  if (!def) return { ok: false, reason: `知らない種類です: ${raw.kind}` };
  const kind = def.id;
  // WORKFLOW.md の routes と同じ扱い: done は省いてよく、そのあと同じ検証を通す
  const after = withDone(raw.stages as Stage[]);
  try {
    validateRoute(after);
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
  // チャットからの提案だけの決まり。WORKFLOW.md を読むときは、done だけの手順も受け付ける（今の動きを変えない）
  if (after.every((s) => s === 'done'))
    return { ok: false, reason: NEEDS_A_STAGE };
  if (def.changes === 'none' && after.includes('implementation'))
    return { ok: false, reason: reportOnlyNoImplementation(def.name) };
  const before = ownRoute(routes, kind);
  if (!before)
    return {
      ok: false,
      reason: `${raw.repo} のいまの手順に「${def.name}」が無いので、変えられません`,
    };
  if (routeEquals(before, after))
    return {
      ok: false,
      reason: 'いまの手順と同じなので、変える必要がありません',
    };
  return { ok: true, repo: raw.repo, kind, before: [...before], after };
}
