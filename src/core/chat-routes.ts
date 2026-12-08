import type { ChatMessage } from '../shared/chat';
import type { RepoRoutes } from '../shared/repo-routes';
import { routeLine } from '../shared/route-change';
import { KIND_NAME, STAGE_LABEL, TICKET_KINDS } from '../shared/types';
import { ROUTE_RULES, STAGES } from './domain';
import { NEEDS_A_STAGE } from './route-proposal';
import { redact } from './redact';
import { githubWorkflowReader, loadWorkflow } from './workflow';
import type { Tracker } from './tracker';

/**
 * 「分身に聞く」の材料のうち、手順（種類ごとのステージの並び）の部分。
 * 手順は、実行が読むのと同じ読み方（GitHub のベースブランチの WORKFLOW.md。無ければ既定）で、本体が読む。
 * モデルは手順の変更を提案できるが、変えるのはカードのボタンを押した本人だけ
 */

/** この会話で本人が承認した変更として材料に入れる件数（「さっきの変更を戻して」のため） */
const APPLIED_LIMIT = 5;

const ERROR_MAX_CHARS = 200;

/** 原因の文を、材料とログに入れられる形にする（秘密を伏せ、改行を畳み、長さを切る） */
export const describeError = (error: unknown): string =>
  [
    ...redact(error instanceof Error ? error.message : String(error))
      .replace(/\s+/g, ' ')
      .trim(),
  ]
    .slice(0, ERROR_MAX_CHARS)
    .join('');

/** 設定の repos それぞれの、いまの手順。1 つの repo を読めなくても、ほかは読む */
export async function readRepoRoutes(
  tracker: Pick<Tracker, 'getBranchSha' | 'getFile'>,
  repos: readonly string[],
  baseBranch: string,
): Promise<RepoRoutes[]> {
  return Promise.all(
    repos.map(async (repo): Promise<RepoRoutes> => {
      try {
        const workflow = await loadWorkflow(
          githubWorkflowReader(tracker, repo, baseBranch),
        );
        return {
          repo,
          routes: workflow.routes,
          escalationAlways: workflow.escalation.always,
          ...(workflow.ignoredRoutes.length
            ? { ignoredRoutes: workflow.ignoredRoutes }
            : {}),
        };
      } catch (error) {
        return { repo, error: describeError(error) };
      }
    }),
  );
}

const stageName = (s: (typeof STAGES)[number]): string =>
  `${STAGE_LABEL[s]}(${s})`;

/** 材料の「手順」の欄 */
export function routesContext(
  repos: RepoRoutes[],
  messages: ChatMessage[],
): string {
  const out = [
    '## 種類ごとの手順（GitHub のベースブランチの WORKFLOW.md を読んだもの）',
    `存在するステージ（この順）: ${STAGES.map(stageName).join(' → ')}`,
    '手順の決まり（守らない変更は使えない）:',
    `  ・${ROUTE_RULES.order}`,
    `  ・${ROUTE_RULES.endsWithDone}`,
    `  ・${ROUTE_RULES.implementationNeedsReview}`,
    '  ・新しいステージは作れない',
    `  ・${NEEDS_A_STAGE}`,
    '  ・調査（investigation）に実装（implementation）は入れられない（コミットも PR も出さない決まり）',
  ];
  for (const r of repos) {
    if (!r.routes) {
      out.push(
        // 原因は短く切り、秘密を伏せたものだけ。材料は全体で提案の記号を無くしてからモデルに渡す（chatPrompt）
        `- ${r.repo}: 手順を読めなかったので、変更の提案は付けない\n  ${r.repo} の手順は読めませんでした: ${r.error ?? '原因不明'}`,
      );
      continue;
    }
    out.push(`- ${r.repo}`);
    for (const kind of TICKET_KINDS)
      out.push(
        `    ${KIND_NAME[kind]}(${kind}): ${(r.routes[kind] ?? []).map(stageName).join(' → ')}`,
      );
  }
  const applied = messages
    .flatMap((m) => (m.proposal?.status === 'applied' ? [m.proposal] : []))
    .slice(-APPLIED_LIMIT)
    .reverse();
  if (applied.length) {
    out.push(
      '## この会話で本人が承認して、手順を変えたもの（新しいものが先。「戻して」はこの before に戻す）',
    );
    for (const p of applied)
      out.push(
        `- ${p.repo} の ${KIND_NAME[p.kind]}(${p.kind}): before=${routeLine(p.before)}（${p.before.join(',')}） → after=${p.after.join(',')}`,
      );
  }
  return out.join('\n');
}
