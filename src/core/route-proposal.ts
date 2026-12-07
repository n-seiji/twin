import { TICKET_KINDS, type Stage, type TicketKind } from '../shared/types';
import type { RawProposal } from '../shared/route-change';
import { routeEquals } from '../shared/route-change';
import { validateRoute, withDone, type Routes } from './domain';

/**
 * 「分身に聞く」が出した手順の変更の提案を、カードにしてよいか決める（純粋な関数）。
 * モデルの文は信じない。repo・種類・ステージが本体の知っているものか、手順の決まり（domain.ts の validateRoute。
 * WORKFLOW.md の routes を読むときと同じもの）を守るか、いまの手順と違うかを確かめる。
 * 使えなければ、本人に見せる理由を返す
 */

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
): ProposalCheck {
  if (!repos.includes(raw.repo))
    return { ok: false, reason: `${raw.repo} は設定の repos にありません` };
  const routes = current.get(raw.repo);
  if (!routes)
    return {
      ok: false,
      reason: `${raw.repo} のいまの手順を読めていないので、変えられません`,
    };
  const kind = TICKET_KINDS.find((k) => k === raw.kind);
  if (!kind) return { ok: false, reason: `知らない種類です: ${raw.kind}` };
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
  const before = routes[kind];
  if (routeEquals(before, after))
    return {
      ok: false,
      reason: 'いまの手順と同じなので、変える必要がありません',
    };
  return { ok: true, repo: raw.repo, kind, before: [...before], after };
}
