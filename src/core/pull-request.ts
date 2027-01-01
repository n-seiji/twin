import { createHash } from 'node:crypto';
import { PR_REOPENED_LABEL, PR_RETRY_LABEL } from '../shared/reply-policy';
import { DEFAULT_KINDS, findKind, type KindDef } from '../shared/definitions';
import type { Ticket, TicketComment, TicketKind } from '../shared/types';
import type { AgentToken, MintOptions } from './agent-identity';
import type { ChosenOption } from './chosen-option';
import { FOOTER, type Escalation } from './prompts';
import {
  PR_BODY_MAX,
  PR_TITLE_MAX,
  sanitizeLine,
  sanitizeProse,
  sanitizeTitle,
} from './public-text';
import { Tracker, type BranchPull, type GhApi } from './tracker';

/**
 * PR を作るのは、エージェントではなくプログラム。
 * 実装のステージが push したブランチで終わったとき、PR が無ければ、分身の本体が draft の PR を作る。
 * エージェントの道具（gh、サンドボックス、ガードの判定）が PR の作成を止めても、チケットは止まらない。
 * エージェントが書くのは、PR にしたい文（title と body）だけ。head と base は、チケットの作業ブランチと設定のベースブランチで、
 * エージェントの出力からは決めない。
 */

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

/** 既定の種類の id に対する PR の type。定義が増やした種類は feat（変更を作らない種類は chore） */
const TYPE_OF_KIND: Record<string, string> = {
  feature: 'feat',
  bug: 'fix',
  docs: 'docs',
};

const prType = (kinds: readonly KindDef[], kind: TicketKind | undefined) =>
  findKind(kinds, kind)?.changes === 'none'
    ? 'chore'
    : (TYPE_OF_KIND[kind ?? ''] ?? 'feat');

/**
 * プログラムが書いた PR の印。本文の末尾の見えない 1 行で、タイトルと、この行より前の本文の SHA-256（先頭 16 文字）を持つ。
 * 本人が PR のタイトルか本文を編集すると、ハッシュが合わなくなる。合わない PR は、分身は書き換えない（編集を上書きしない）
 */
const PULL_MARK = /\n?<!-- twin:pr hash=([0-9a-f]{16}) -->\s*$/;
const pullHash = (title: string, body: string): string =>
  createHash('sha256').update(`${title}\n${body}`).digest('hex').slice(0, 16);

/** この PR が、プログラムが書いたままか（印があり、ハッシュが合う）。本人が編集していれば false */
export function isUntouchedProgramPull(pr: {
  title: string;
  body: string;
}): boolean {
  const m = PULL_MARK.exec(pr.body);
  return Boolean(m && m[1] === pullHash(pr.title, pr.body.slice(0, m.index)));
}

/**
 * PR のタイトルと本文。公開リポジトリに載るので、エージェントの文は無害化する（public-text.ts）。
 * 末尾の `Closes #n` は、プログラムが 1 行だけ書く（エージェントが書いた閉じる語は、無害化で閉じる語として働かなくなる）。
 * 最後に、編集を見分ける印（isUntouchedProgramPull）を付ける
 */
export function buildPullRequest(i: {
  repo: string;
  ticket: { number: number; title: string; kind?: TicketKind };
  /** いま定義されている種類。省くと既定 */
  kinds?: readonly KindDef[];
  proposal?: PullProposal;
  secrets?: string[];
}): { title: string; body: string } {
  const o = { repo: i.repo, secrets: i.secrets };
  const fallbackTitle = `${prType(i.kinds ?? DEFAULT_KINDS, i.ticket.kind)}: ${i.ticket.title}`;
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
  const text = `${body}\n\nCloses #${i.ticket.number}${FOOTER}`;
  return {
    title,
    body: `${text}\n<!-- twin:pr hash=${pullHash(title, text)} -->`,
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
      const tracker = new Tracker(d.ghFor(token), undefined, d.signal);
      return {
        identity: 'agent',
        create: (repo, pull) => tracker.createDraftPull(repo, pull),
      };
    },
  };
}

export type EnsureResult =
  | { kind: 'exists'; number: number; url: string }
  /** 本人が閉じた（マージしていない）PR がある。新しい PR は作らない（本人が断ったものを、作り直さない） */
  | { kind: 'closed'; number: number; url: string }
  /** マージ済みの PR がある。作るものは無い */
  | { kind: 'merged'; number: number; url: string }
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
  kinds?: readonly KindDef[];
  proposal?: PullProposal;
  secrets: string[];
  creators: PullCreators;
}

/** この作業ブランチに、すでに PR があるときの結果（open を優先し、次にマージ済み、最後に閉じたもの） */
function settledPull(
  pulls: BranchPull[],
): Extract<EnsureResult, { kind: 'exists' | 'closed' | 'merged' }> | undefined {
  for (const kind of ['open', 'merged', 'closed'] as const) {
    const pr = pulls.find((p) => p.state === kind);
    if (pr)
      return {
        kind: kind === 'open' ? 'exists' : kind,
        number: pr.number,
        url: pr.url,
      };
  }
  return undefined;
}

const NO_PERMISSION =
  /HTTP (?:401|403|404)|Resource not accessible|Bad credentials/i;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * PR があることを確かめ、無ければ作る。中止だけは呼び出し元に伝える（失敗は kind: 'failed'）。
 * 作る条件は、GitHub が見せるものだけ: 作業ブランチが GitHub にあり、ベースより先のコミットがあり、この作業ブランチの PR が
 * どの状態でも無い（閉じた PR は本人が断ったもの、マージ済みは終わったもの。どちらも作り直さない）。
 * エージェントが書き換えられるローカルの git は見ない
 */
export async function ensurePullRequest(
  c: EnsureContext,
): Promise<EnsureResult> {
  try {
    const found = await c.tracker.findBranchPulls(c.repo, c.branch);
    const settled = settledPull(found);
    if (settled) return settled;
    const ahead = await c.tracker.branchAhead(c.repo, c.baseBranch, c.branch);
    if (!ahead.exists) return { kind: 'no_branch' };
    if (ahead.ahead === 0) return { kind: 'not_ahead' };
    const pull = {
      ...buildPullRequest({
        repo: c.repo,
        ticket: c.ticket,
        kinds: c.kinds,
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
          if (c.tracker.isCancellation(error)) throw error;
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
      if (c.tracker.isCancellation(error)) throw error;
      // 同時に別の経路が作っていたときは、できているので成功にする
      const raced = await c.tracker
        .findBranchPulls(c.repo, c.branch)
        .catch(() => []);
      const already = settledPull(raced);
      if (already) return already;
      throw error;
    }
  } catch (error) {
    if (c.tracker.isCancellation(error)) throw error;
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

/**
 * 実装が提案した title と body で、プログラムが作った draft の PR の文を更新する。
 * 再実行では、PR を実装の前に（既定の文で）作るので、エージェントの文は、実装が終わってからでないと使えない。
 * 更新するのは、いま GitHub にある PR が、プログラムが書いたまま（印とハッシュが合う）のときだけ。本人が編集した PR は書き換えない。
 * 中止だけは呼び出し元に伝える
 */
export async function refreshPullText(
  c: EnsureContext,
  number: number,
): Promise<'updated' | 'unchanged' | 'edited' | 'closed' | 'failed'> {
  if (!c.proposal) return 'unchanged';
  try {
    const live = (await c.tracker.findBranchPulls(c.repo, c.branch)).find(
      (p) => p.number === number,
    );
    if (!live || live.state !== 'open') return 'closed';
    if (!isUntouchedProgramPull(live)) return 'edited';
    const next = buildPullRequest({
      repo: c.repo,
      ticket: c.ticket,
      kinds: c.kinds,
      proposal: c.proposal,
      secrets: c.secrets,
    });
    if (next.title === live.title && next.body === live.body)
      return 'unchanged';
    await c.tracker.updatePull(c.repo, number, next);
    return 'updated';
  } catch (error) {
    if (c.tracker.isCancellation(error)) throw error;
    return 'failed';
  }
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

/** 本人が閉じた PR がある。新しい PR は作らず、本人に決めてもらう */
export const PR_CLOSED_REASON = 'pr_closed';

export function prClosedEscalation(pr: {
  number: number;
  url: string;
}): Escalation {
  return {
    headline: '閉じた PR がある',
    background: `この作業ブランチの PR #${pr.number}（${pr.url}）は、マージされずに閉じられています。閉じたのはあなたの判断かもしれないので、分身は新しい PR を作りません。`,
    question: 'どうしますか？',
    options: [
      {
        label: PR_REOPENED_LABEL,
        consequence:
          'GitHub で PR を開き直してから選んでください。この PR を前提に、続きから進めます。',
      },
      {
        label: '方針を書いて指示する',
        consequence:
          '書いた方針を持って、実装の段階をやり直します。PR は、あなたが再オープンするまで作りません。',
        needs_input: true,
        input_hint: '直してほしい点や、進め方',
      },
    ],
    look_at: [],
  };
}

/**
 * 「PR を作れなかった」確認に本人が「もう一度試す」と答えた、または「閉じた PR がある」確認に「再オープンした」と答えたか。
 * 答えたときだけ、実装のやり直し（エージェントの実行）をせず、PR を確かめる手順だけをやり直す。
 * 再試行は決まりを緩める効果なので、アプリが記録した答え（recorded）だけを認める。Issue に直接書いた返信は、分身も本人の名前で書ける。
 * 実装の成果は、確認より前のステージのコメントが advance で終わっていること
 */
export function prRetryRequested(
  comments: TicketComment[],
  owner: string,
  chosenFor: (reason: string) => ChosenOption | undefined,
): boolean {
  const at = comments.findLastIndex(
    (c) => c.author === owner && c.marker?.kind === 'escalation',
  );
  const ask = comments[at];
  const reason = ask?.marker?.attrs.reason;
  const answer =
    reason === PR_FAILED_REASON
      ? PR_RETRY_LABEL
      : reason === PR_CLOSED_REASON
        ? PR_REOPENED_LABEL
        : undefined;
  if (!reason || !answer) return false;
  const stage = comments
    .slice(0, at)
    .findLast((c) => c.author === owner && c.marker?.kind === 'stage');
  if (
    stage?.marker?.attrs.stage !== 'implementation' ||
    stage.marker.attrs.outcome !== 'advance'
  )
    return false;
  const chosen = chosenFor(reason);
  return chosen?.recorded === true && chosen.label === answer;
}

/** 画面に出すときの、ボタンの意味。answer: 相談への答えが「PR を作る」こと。replaces: 相談には答えず、PR を作って先へ進める */
export type OpenPrOffer = 'answer' | 'replaces';

/** 相談の記録（分身の本体が書いたもの）から分かる、いまの相談の事実。文面は使わない */
export interface RecoverAsk {
  /** いまの確認の、core の記録の reason。記録が無ければ undefined（古い確認、別の Mac で出した確認） */
  reason: string | undefined;
  /** その確認に、許可の記録（止めた操作の入力）か、許可を求めた操作の記録がある */
  hasPermitRecord: boolean;
  /** 止めた操作を見せる相談の、止めた操作の種類（ガードの判定）。記録が無ければ undefined */
  kinds?: string[];
}

/** PR を作ることが答えだと、reason だけで言える相談（プログラムが組んだ「PR を作れなかった」、ガードが止めた PR の作成） */
const PR_ANSWER_REASONS: readonly string[] = [PR_FAILED_REASON, 'open_pr'];
/** 分身が自分で書いた確認。文面が PR の作成のことかは、プログラムには分からない */
const AGENT_WRITTEN_REASON = 'agent';

/**
 * 「PR を作って続ける」を出してよい / 受けてよいか。分かるのは Issue の状態、段階、相談の記録だけで、
 * ブランチと PR の有無は、呼ぶ側が GitHub から確かめる（ensurePullRequest）。
 * 相談の種類（reason）は、記録から決める。文面（人に見せる文）は読まない:
 * - PR を作ることが答えの相談（pr_failed。止めた操作が PR の作成だけの open_pr）: そのまま答えになる
 * - 分身が書いた確認（agent）: 何を聞いているか分からないので、答えの代わりに押すボタンとして出す（replaces）
 * - ほかの相談（マージ、作業用のコピーの汚れ、許可の依頼など）と、許可の記録があるものは出さない（許可の申し出を捨てないため）
 */
export function recoverOffer(
  ticket: Ticket,
  owner: string,
  ask: RecoverAsk,
): { offer: OpenPrOffer } | { blocker: string } {
  if (ticket.author !== owner)
    return { blocker: '本人が作った Issue ではありません' };
  if (ticket.state === 'closed') return { blocker: 'Issue は閉じています' };
  if (!ticket.needsHuman)
    return { blocker: 'いまは本人の返答待ちではありません' };
  if (ticket.stage !== 'implementation')
    return {
      blocker: '実装の段階の返答待ちのチケットだけ、PR を作って続けられます',
    };
  if (ask.reason === undefined)
    return { blocker: 'いまの確認の記録が、この Mac にありません' };
  if (ask.hasPermitRecord)
    return {
      blocker:
        'いまの確認には、許可の記録があります。確認に答えてください（PR を作ると、許可の申し出が消えます）',
    };
  // open_pr の相談は、止めた操作が PR の作成だけのときだけ。外部への送信などが一緒に止められていれば、PR を作っても答えにならない
  if (ask.reason === 'open_pr')
    return ask.kinds?.length && ask.kinds.every((k) => k === 'open_pr')
      ? { offer: 'answer' }
      : {
          blocker:
            'いまの確認には、PR の作成のほかに止めた操作があります。確認に答えてください',
        };
  if (PR_ANSWER_REASONS.includes(ask.reason)) return { offer: 'answer' };
  if (ask.reason === AGENT_WRITTEN_REASON) return { offer: 'replaces' };
  return {
    blocker: `いまの確認（${ask.reason}）は、PR を作ることでは答えになりません`,
  };
}

/** 「PR を作って続ける」を押したあとに、本人の返答として Issue に書く文 */
export const recoveredReply = (number: number, url: string): string =>
  `PR #${number} を作成しました（${url}）。実装は済んでいるので、この PR を前提に次へ進んでください。`;
