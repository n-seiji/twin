import { DEFAULT_KINDS, type KindDef } from '../shared/definitions';
import {
  routeEquals,
  routeLine,
  type ChatProposal,
  type ProposalStatus,
} from '../shared/route-change';
import { routesOf } from './domain';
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
    /** いま定義されている種類（definitions.yaml）。省くと既定 */
    loadKinds?: () => readonly KindDef[];
  },
  rawId: unknown,
): Promise<ChatProposal> {
  const { tracker, home } = deps;
  const p = pendingProposal(home, rawId);
  const fail = (reason: string): never => {
    try {
      updateProposal(home, p.id, { status: 'failed', reason });
    } catch (error) {
      throw new Error(
        reason +
          ' ' +
          redact(error instanceof Error ? error.message : String(error)),
      );
    }
    throw new Error(reason);
  };
  // カードが言ったこと（コミットの先、PR のマージの扱い）は、カードを出したときの設定のもの。変わっていれば、言ったことが嘘になる
  const checkedConfig = () => {
    const config = home.loadConfig();
    const base = config.defaults.base_branch;
    if (base !== p.baseBranch)
      return fail(
        `ベースブランチの設定が変わりました（カード: ${p.baseBranch}、いま: ${base}）。変更していません。もう一度頼んでください`,
      );
    if (config.autonomy !== p.autonomy)
      return fail(
        `任せ方の設定が変わりました（カード: ${p.autonomy}、いま: ${config.autonomy}）。カードの「起きること」が合わなくなったので、変更していません。もう一度頼んでください`,
      );
    if (!config.repos.includes(p.repo))
      return fail(
        `対象リポジトリの設定が変わり、${p.repo} が対象から外れました。変更していません。もう一度頼んでください`,
      );
    return config;
  };
  const base = checkedConfig().defaults.base_branch;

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

  // 通信中の変更も拾う。ここから PUT までは非同期処理を挟まない。
  const config = checkedConfig();
  const kinds = deps.loadKinds?.() ?? DEFAULT_KINDS;
  let current: Workflow;
  try {
    current = file
      ? parseWorkflow(file.text, WORKFLOW_FILE, kinds)
      : { ...DEFAULT_WORKFLOW, routes: routesOf(kinds) };
  } catch (error) {
    return fail(
      `${WORKFLOW_FILE} を読み込めませんでした: ${redact(error instanceof Error ? error.message : String(error))}`,
    );
  }
  const now = current.routes[p.kind];
  if (!now)
    return fail(
      `種類「${p.kind}」は、いまの定義（definitions.yaml）にありません。変更していません。もう一度頼んでください`,
    );
  if (!routeEquals(now, p.before))
    return fail(
      `カードを出したあとに、手順が変わっていました（いまの手順: ${routeLine(now)}）。変更していません。もう一度頼んでください`,
    );
  const check = validateProposal(
    { repo: p.repo, kind: p.kind, stages: p.after },
    config.repos,
    new Map([[p.repo, current.routes]]),
    kinds,
  );
  if (!check.ok) return fail(`この変更はできません: ${check.reason}`);

  // 書き換えの失敗（GitHub には何も書いていない）と、GitHub の失敗は、別の手順として伝える
  let text: string;
  try {
    text = editRoute(file?.text, p.kind, check.after);
  } catch (error) {
    return fail(
      `${WORKFLOW_FILE} の routes を書き換えられなかったので、GitHub には何も書いていません: ${redact(error instanceof Error ? error.message : String(error))}`,
    );
  }
  let commitUrl: string;
  try {
    ({ commitUrl } = await tracker.putFile(p.repo, WORKFLOW_FILE, {
      branch: base,
      message: commitMessage(p, check.after),
      text,
      sha: file?.sha,
    }));
  } catch (error) {
    return fail(applyErrorMessage(error, base));
  }
  // コミットは済んだ。カードの記録を更新できなくても、済んだことは隠さず、コミットの結果を返す
  try {
    return updateProposal(home, p.id, { status: 'applied', commitUrl });
  } catch (error) {
    return {
      ...p,
      status: 'applied',
      commitUrl,
      note: `コミットは済んでいますが、カードの記録を更新できませんでした。開き直すと待っている状態に見えても、もう一度押さないでください。${redact(error instanceof Error ? error.message : String(error))}`,
    };
  }
}

function commitMessage(p: ChatProposal, after: ChatProposal['after']): string {
  return `chore: change the ${p.kind} route from chat

The owner pressed the button on a proposal card in the twin chat.
Only routes.${p.kind} in ${WORKFLOW_FILE} is edited.

before: ${p.before.join(', ')}
after: ${after.join(', ')}
`;
}
