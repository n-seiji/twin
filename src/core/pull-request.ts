import type { Ticket, TicketComment, TicketKind } from '../shared/types';
import type { AgentToken, MintOptions } from './agent-identity';
import { FOOTER, type Escalation } from './prompts';
import {
  PR_BODY_MAX,
  PR_TITLE_MAX,
  sanitizeLine,
  sanitizeProse,
  sanitizeTitle,
} from './public-text';
import { Tracker, type GhApi } from './tracker';

/**
 * PR を作るのは、エージェントではなくプログラム。
 * 実装のステージが push したブランチで終わったとき、PR が無ければ、分身の本体が draft の PR を作る。
 * エージェントの道具（gh、サンドボックス、ガードの判定）が PR の作成を止めても、チケットは止まらない。
 * エージェントが書くのは、PR にしたい文（title と body）だけ。head と base は、チケットの作業ブランチと設定のベースブランチで、
 * エージェントの出力からは決めない。
 */

/** 「もう一度試す」の選択肢の文。答えをこの文で読み戻す */
export const PR_RETRY_LABEL = 'もう一度試す';
/** PR を作れなかった確認の reason（orchestrator.ts の escalate('pr_failed', ...) と同じ。test/ask-group.test.ts がソースから拾う） */
export const PR_FAILED_REASON = 'pr_failed';

export interface PullProposal {
  title?: string;
  body?: string;
}

/** ステージの出力の pull_request。外から来るデータなので、文字列のものだけを読む */
export function parsePullProposal(v: unknown): PullProposal | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const title = typeof o.title === 'string' ? o.title.trim() : '';
  const body = typeof o.body === 'string' ? o.body.trim() : '';
  if (!title && !body) return undefined;
  return { ...(title ? { title } : {}), ...(body ? { body } : {}) };
}

const TYPE_OF_KIND: Record<TicketKind, string> = {
  feature: 'feat',
  bug: 'fix',
  docs: 'docs',
  investigation: 'chore',
};

/**
 * PR のタイトルと本文。公開リポジトリに載るので、エージェントの文は無害化する（public-text.ts）。
 * 末尾の `Closes #n` は、プログラムが 1 行だけ書く（エージェントが書いた閉じる語は、無害化で落ちる）
 */
export function buildPullRequest(i: {
  repo: string;
  ticket: { number: number; title: string; kind?: TicketKind };
  proposal?: PullProposal;
  secrets?: string[];
}): { title: string; body: string } {
  const o = { repo: i.repo, secrets: i.secrets };
  const fallbackTitle = `${TYPE_OF_KIND[i.ticket.kind ?? 'feature']}: ${i.ticket.title}`;
  const title =
    sanitizeTitle(i.proposal?.title ?? '', { ...o, max: PR_TITLE_MAX }) ||
    sanitizeTitle(fallbackTitle, { ...o, max: PR_TITLE_MAX }) ||
    `chore: #${i.ticket.number}`;
  const written = sanitizeProse(i.proposal?.body ?? '', {
    ...o,
    max: PR_BODY_MAX,
  });
  const body =
    written ||
    `## 何を変えたか\n課題「${sanitizeLine(i.ticket.title, { ...o, max: 200 })}」への対応です。経緯と確認した内容は、Issue #${i.ticket.number} のコメントにあります。`;
  return {
    title,
    body: `${body}\n\nCloses #${i.ticket.number}${FOOTER}`,
  };
}

export interface PullCreator {
  /** agent: 分身用の GitHub App の身元（PR の作者は `<app>[bot]`）。owner: 本人の gh の身元 */
  identity: 'agent' | 'owner';
  create(
    repo: string,
    pull: { title: string; body: string; head: string; base: string },
  ): Promise<{ number: number; url: string }>;
}

export interface PullCreators {
  owner: PullCreator;
  /** 分身用の GitHub App があるときだけ。トークンを作れなければ投げる */
  agent?: () => Promise<PullCreator>;
}

/**
 * PR を作る身元。分身用の GitHub App が設定されていれば、まずその身元（トークンは PR の作成に要る Pull requests の書き込みを持つ）。
 * 本人の身元で作った PR は、本人が自分の PR を承認できない設定のリポジトリで、マージの確認に困るので、App を先にする。
 * App が使えないとき（トークンを作れない、App に PR を作る権限が無い）は、本人の身元で作る。作るのは draft の PR だけで、
 * マージ、ready、ブランチの更新ではないので、ruleset が守るものには触れない
 */
export function pullCreators(d: {
  owner: Tracker;
  appId?: string;
  agentAppKey?: string;
  repo: string;
  mint: (o: Omit<MintOptions, 'fetch' | 'now'>) => Promise<AgentToken>;
  /** このトークンで GitHub を呼ぶ関数（既定は GH_TOKEN を渡した gh） */
  ghFor: (token: string) => GhApi;
  signal?: AbortSignal;
  /** 作ったトークンは、画面にもログにもコメントにも出さない */
  onToken?: (token: string) => void;
}): PullCreators {
  const owner: PullCreator = {
    identity: 'owner',
    create: (repo, pull) => d.owner.createDraftPull(repo, pull),
  };
  if (!d.appId) return { owner };
  const appId = d.appId;
  return {
    owner,
    agent: async () => {
      if (!d.agentAppKey)
        throw new Error(
          '分身用の GitHub App の秘密鍵が読み込まれていません。設定で .pem を読み込んでください',
        );
      const { token } = await d.mint({
        appId,
        privateKey: d.agentAppKey,
        repo: d.repo,
        signal: d.signal,
      });
      d.onToken?.(token);
      const tracker = new Tracker(d.ghFor(token));
      return {
        identity: 'agent',
        create: (repo, pull) => tracker.createDraftPull(repo, pull),
      };
    },
  };
}

export type EnsureResult =
  | { kind: 'exists'; number: number; url: string }
  | {
      kind: 'created';
      number: number;
      url: string;
      identity: 'agent' | 'owner';
      /** 本人の身元で作ったときの理由（App が設定されているのに使えなかった場合） */
      fallback?: string;
    }
  | { kind: 'no_branch' }
  | { kind: 'not_ahead' }
  | { kind: 'failed'; error: string };

export interface EnsureContext {
  tracker: Tracker;
  repo: string;
  branch: string;
  baseBranch: string;
  ticket: { number: number; title: string; kind?: TicketKind };
  proposal?: PullProposal;
  secrets: string[];
  creators: PullCreators;
}

const NO_PERMISSION =
  /HTTP (?:401|403|404)|Resource not accessible|Bad credentials/i;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * PR があることを確かめ、無ければ作る。投げない（失敗は kind: 'failed'）。
 * 作る条件は、GitHub が見せるものだけ: 作業ブランチが GitHub にあり、ベースより先のコミットがあり、open の PR が無い。
 * エージェントが書き換えられるローカルの git は見ない
 */
export async function ensurePullRequest(
  c: EnsureContext,
): Promise<EnsureResult> {
  try {
    const found = await c.tracker.findOpenPulls(c.repo, c.branch);
    if (found.length) return { kind: 'exists', ...found[0]! };
    const ahead = await c.tracker.branchAhead(c.repo, c.baseBranch, c.branch);
    if (!ahead.exists) return { kind: 'no_branch' };
    if (ahead.ahead === 0) return { kind: 'not_ahead' };
    const pull = {
      ...buildPullRequest({
        repo: c.repo,
        ticket: c.ticket,
        proposal: c.proposal,
        secrets: c.secrets,
      }),
      head: c.branch,
      base: c.baseBranch,
    };
    let fallback: string | undefined;
    try {
      if (c.creators.agent) {
        try {
          const agent = await c.creators.agent();
          const made = await agent.create(c.repo, pull);
          return { kind: 'created', ...made, identity: 'agent' };
        } catch (error) {
          // 作り方の違い（トークンを作れない、権限が無い）だけ、本人の身元に切り替える。内容を断られた（422 など）ときは、身元を変えても同じ
          if (
            !NO_PERMISSION.test(message(error)) &&
            !/GitHub App|秘密鍵|installation/.test(message(error))
          )
            throw error;
          fallback = `分身用の GitHub App では作れませんでした（${sanitizeLine(message(error), { secrets: c.secrets, max: 160 })}）`;
        }
      }
      const made = await c.creators.owner.create(c.repo, pull);
      return {
        kind: 'created',
        ...made,
        identity: 'owner',
        ...(fallback ? { fallback } : {}),
      };
    } catch (error) {
      // 同時に別の経路が作っていたときは、できているので成功にする
      const raced = await c.tracker
        .findOpenPulls(c.repo, c.branch)
        .catch(() => []);
      if (raced.length) return { kind: 'exists', ...raced[0]! };
      throw error;
    }
  } catch (error) {
    return { kind: 'failed', error: message(error) };
  }
}

/** 失敗したら、少し待って 1 回だけやり直す（一時的な失敗が多い）。それでも失敗なら failed */
export async function ensurePullRequestWithRetry(
  c: EnsureContext,
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise((r) => setTimeout(r, ms)),
  onRetry?: (error: string) => void,
): Promise<EnsureResult> {
  const first = await ensurePullRequest(c);
  if (first.kind !== 'failed') return first;
  onRetry?.(first.error);
  await sleep(3000);
  return ensurePullRequest(c);
}

/** GitHub のエラーを、平易な言葉にする（原文は短く添える） */
export function plainGitHubError(raw: string, secrets: string[] = []): string {
  const status = /HTTP (\d{3})/.exec(raw)?.[1];
  const meaning =
    status === '401' || /Bad credentials/i.test(raw)
      ? 'GitHub が認証を受け付けませんでした（gh のログインか、分身用の GitHub App の設定を確かめてください）'
      : status === '403' || /Resource not accessible/i.test(raw)
        ? 'PR を作る権限がありません（gh のログインしているアカウントか、分身用の GitHub App の権限を確かめてください）'
        : status === '404'
          ? 'リポジトリか作業ブランチが GitHub に見つかりません'
          : status === '422'
            ? 'GitHub が PR の内容を受け付けませんでした（ブランチの状態か、既にある PR が原因かもしれません）'
            : status && status.startsWith('5')
              ? 'GitHub 側の一時的な障害です'
              : /dial tcp|no such host|connection refused|TLS|network|応答しませんでした/i.test(
                    raw,
                  )
                ? 'GitHub に接続できませんでした（ネットワークを確かめてください）'
                : 'GitHub の呼び出しに失敗しました';
  const excerpt = sanitizeLine(raw, { secrets, max: 240 });
  return `${meaning}。GitHub の応答: ${excerpt}`;
}

/** PR を作れなかったときの、プログラムが組む確認。PR を本人が手で作る案は出さない */
export function prFailedEscalation(
  error: string,
  branch: string,
  baseBranch: string,
  secrets: string[] = [],
): Escalation {
  return {
    headline: 'PR を作れなかった',
    background: `実装は済んで、作業ブランチ（${branch}）は GitHub にあります。分身の本体が ${baseBranch} への draft の PR を作ろうとしましたが、2 回とも失敗しました。${plainGitHubError(error, secrets)}`,
    question: 'どうしますか？',
    options: [
      {
        label: PR_RETRY_LABEL,
        consequence:
          'PR を作る手順だけをやり直します（分身は動かしません）。作れたら、続きから進めます。',
      },
      {
        label: '方針を書いて指示する',
        consequence: '書いた方針を持って、実装の段階をやり直します。',
        needs_input: true,
        input_hint: '直してほしい点や、進め方',
      },
    ],
    recommended: 1,
    recommended_reason:
      '一時的な失敗なら、もう一度で通ることが多いです。続けて失敗するときは、上の GitHub の応答を見て、方針を書いてください。',
    look_at: [],
  };
}

/**
 * 「PR を作れなかった」確認に、本人が「もう一度試す」と答えたか。
 * 答えたときだけ、実装のやり直し（エージェントの実行）をせず、PR を作る手順だけをやり直す。
 * 実装の成果は、確認より前のステージのコメントが advance で終わっていること
 */
export function prRetryRequested(
  comments: TicketComment[],
  owner: string,
): boolean {
  const at = comments.findLastIndex(
    (c) => c.author === owner && c.marker?.kind === 'escalation',
  );
  const ask = comments[at];
  if (!ask || ask.marker?.attrs.reason !== PR_FAILED_REASON) return false;
  const stage = comments
    .slice(0, at)
    .findLast((c) => c.author === owner && c.marker?.kind === 'stage');
  if (
    stage?.marker?.attrs.stage !== 'implementation' ||
    stage.marker.attrs.outcome !== 'advance'
  )
    return false;
  const replies = comments
    .slice(at + 1)
    .filter((c) => !c.byTwin && c.author === owner);
  return (
    replies.length > 0 &&
    replies.every((r) =>
      new RegExp(`^\\d+\\.\\s*${PR_RETRY_LABEL}`).test(r.body.trim()),
    )
  );
}

/**
 * 「PR を作って続ける」を出してよい / 受けてよいチケットか。分かるのは Issue の状態と段階だけで、
 * ブランチと PR の有無は、呼ぶ側が GitHub から確かめる（ensurePullRequest）。理由を返せば、受けない
 */
export function recoverBlocker(
  ticket: Ticket,
  owner: string,
): string | undefined {
  if (ticket.author !== owner) return '本人が作った Issue ではありません';
  if (ticket.state === 'closed') return 'Issue は閉じています';
  if (!ticket.needsHuman) return 'いまは本人の返答待ちではありません';
  if (ticket.stage !== 'implementation')
    return '実装の段階の返答待ちのチケットだけ、PR を作って続けられます';
  return undefined;
}

/** 「PR を作って続ける」を押したあとに、本人の返答として Issue に書く文 */
export const recoveredReply = (number: number, url: string): string =>
  `PR #${number} を作成しました（${url}）。実装は済んでいるので、この PR を前提に次へ進んでください。`;
