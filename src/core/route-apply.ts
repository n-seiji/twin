import {
  routeEquals,
  routeLine,
  type ChatProposal,
  type ProposalStatus,
} from '../shared/route-change';
import { findProposal, updateProposal } from './chat-store';
import type { TwinHome } from './home';
import { redact } from './redact';
import { validateProposal } from './route-proposal';
import type { Tracker } from './tracker';
import { editRoute } from './workflow-edit';
import { DEFAULT_WORKFLOW, parseWorkflow, type Workflow } from './workflow';

/**
 * 手順の変更を適用する（カードの「この手順に変える」）。画面から受け取るのはカードの id だけで、
 * 何をどこへ書くかは、会話に保存してあるカード（core が検証して保存したもの）から決める。
 *
 * 書くのは、設定の repo のベースブランチの WORKFLOW.md の routes.<kind> だけ（ファイルの名前は定数）。
 * Contents API の PUT 1 回で、本人の gh の認証（分身の GitHub App ではない）。作業用のコピーや git は使わない。
 * 保護されたブランチなどで断られても、ほかの経路には切り替えない
 */

/** 書き換える唯一のファイル。画面からも、モデルの出力からも、変えられない */
export const WORKFLOW_FILE = 'WORKFLOW.md';

const STATUS_WORD: Record<ProposalStatus, string> = {
  pending: '待っている',
  applied: '適用済み',
  cancelled: 'やめたもの',
  failed: '失敗したもの',
};

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** RPC の境界。id の形だけを受け付ける */
export function parseProposalId(raw: unknown): string {
  if (typeof raw !== 'string' || !ID.test(raw))
    throw new Error('提案の id の形が違います');
  return raw;
}

function pendingProposal(home: TwinHome, raw: unknown): ChatProposal {
  const id = parseProposalId(raw);
  const p = findProposal(home, id);
  if (!p) throw new Error('この提案は会話に残っていません');
  if (p.status !== 'pending')
    throw new Error(
      `この提案は、${STATUS_WORD[p.status]}ので、もう動かせません`,
    );
  return p;
}

export function cancelProposal(home: TwinHome, raw: unknown): ChatProposal {
  const p = pendingProposal(home, raw);
  return updateProposal(home, p.id, { status: 'cancelled' });
}

/** GitHub の拒否を、本人に分かる言い方にする。原因が分からないものは、伏せた原文を添える */
export function applyErrorMessage(error: unknown, baseBranch: string): string {
  const text = error instanceof Error ? error.message : String(error);
  if (
    /protected branch|must be made through a pull request|required status check|repository rule|GH006|GH013/i.test(
      text,
    )
  )
    return `${baseBranch} ブランチが保護されているため、API から直接コミットできませんでした。保護の設定を変えるか、WORKFLOW.md の routes を PR で直してください（ほかの経路では書きません）`;
  if (
    /HTTP 409|does not match|wasn't supplied|is at .* but expected/i.test(text)
  )
    return 'WORKFLOW.md が、読んだあとに別のところで変わっていたので、上書きしていません。もう一度頼んでください';
  return `GitHub に書けませんでした: ${redact(text)}`;
}

export async function applyProposal(
  deps: {
    tracker: Pick<Tracker, 'getBranchSha' | 'getFileWithSha' | 'putFile'>;
    home: TwinHome;
  },
  rawId: unknown,
): Promise<ChatProposal> {
  const { tracker, home } = deps;
  const p = pendingProposal(home, rawId);
  const fail = (reason: string): never => {
    updateProposal(home, p.id, { status: 'failed', reason });
    throw new Error(reason);
  };
  const config = home.loadConfig();
  const base = config.defaults.base_branch;

  let file: { text: string; sha: string } | undefined;
  try {
    file = await tracker.getFileWithSha(
      p.repo,
      WORKFLOW_FILE,
      await tracker.getBranchSha(p.repo, base),
    );
  } catch (error) {
    return fail(
      `${p.repo} の ${WORKFLOW_FILE} を読めませんでした: ${redact(error instanceof Error ? error.message : String(error))}`,
    );
  }

  // いまのファイルで、もう一度確かめる（カードを出してから変わっているかもしれない）
  let current: Workflow;
  try {
    current = file ? parseWorkflow(file.text, WORKFLOW_FILE) : DEFAULT_WORKFLOW;
  } catch (error) {
    return fail(
      `${WORKFLOW_FILE} を読み込めませんでした: ${redact(error instanceof Error ? error.message : String(error))}`,
    );
  }
  if (!routeEquals(current.routes[p.kind], p.before))
    return fail(
      `カードを出したあとに、手順が変わっていました（いまの手順: ${routeLine(current.routes[p.kind])}）。変更していません。もう一度頼んでください`,
    );
  const check = validateProposal(
    { repo: p.repo, kind: p.kind, stages: p.after },
    config.repos,
    new Map([[p.repo, current.routes]]),
  );
  if (!check.ok) return fail(`この変更はできません: ${check.reason}`);

  let commitUrl: string;
  try {
    ({ commitUrl } = await tracker.putFile(p.repo, WORKFLOW_FILE, {
      branch: base,
      message: commitMessage(p, check.after),
      text: editRoute(file?.text, p.kind, check.after),
      sha: file?.sha,
    }));
  } catch (error) {
    return fail(applyErrorMessage(error, base));
  }
  return updateProposal(home, p.id, { status: 'applied', commitUrl });
}

function commitMessage(p: ChatProposal, after: ChatProposal['after']): string {
  return `chore: change the ${p.kind} route from chat

The owner pressed the button on a proposal card in the twin chat.
Only routes.${p.kind} in ${WORKFLOW_FILE} is edited.

before: ${p.before.join(', ')}
after: ${after.join(', ')}
`;
}
