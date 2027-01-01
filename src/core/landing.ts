import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import type { Autonomy, PullRequest, TicketComment } from '../shared/types';
import { isLandingReason, type LandingReason } from '../shared/ask-group';
import { HUMAN_NEEDED_LEAD } from '../shared/escalation';
import { marker, ticketId, type TicketRef } from './domain';
import {
  approvedMergeCarryover,
  type Carryover,
  type ConflictRecord,
  type StopRecord,
  type UnpushedRecord,
} from './merge-carryover';
import { sanitizeLine } from './public-text';
import {
  FOOTER,
  parseReviewDetail,
  type Escalation,
  type LookAtPlace,
} from './prompts';
import type { SandboxedStep } from './sandboxed-command';
import { CanceledBeforeSend, type PullStatus, type Tracker } from './tracker';
import type { Workflow } from './workflow';
import { uncommittedPaths } from './workspace-checks';
import type { Exec, Gits, Workspaces } from './workspace';

/**
 * 着地（仕様書 7.7）。結果共有のあと、PR をマージするか、本人に聞くかを決める。
 * マージするのは分身の本体だけ（エージェントには gh pr merge を出させない）。
 */

// ---- 人が見る下限（レビュアーの判断とは別に、コードで決める） ----

export interface DiffStat {
  lines: number;
  files: number;
}

const escapeRegex = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

/** `**` は階層をまたぎ、`*` は 1 階層の中。パターンはパス全体に当てる */
export function matchesGlob(file: string, pattern: string): boolean {
  const body = pattern
    .split('**/')
    .map((seg) =>
      seg
        .split('**')
        .map((part) => part.split('*').map(escapeRegex).join('[^/]*'))
        .join('.*'),
    )
    .join('(?:.*/)?');
  return new RegExp(`^${body}$`, 'i').test(file);
}

export function humanReviewFloor(
  stat: DiffStat,
  paths: string[],
  workflow: Pick<Workflow, 'merge'>,
): { needed: boolean; reasons: string[] } {
  const { max_lines, max_files, sensitive_paths } = workflow.merge;
  const touched = paths.filter((p) =>
    sensitive_paths.some((pattern) => matchesGlob(p, pattern)),
  );
  const reasons = [
    ...(stat.lines > max_lines
      ? [`変更が ${stat.lines} 行あり、上限（${max_lines} 行）を超えています`]
      : []),
    ...(stat.files > max_files
      ? [
          `変更したファイルが ${stat.files} 個あり、上限（${max_files} 個）を超えています`,
        ]
      : []),
    ...(touched.length
      ? [`人が見る決まりのパスを変えています: ${touched.join('、')}`]
      : []),
  ];
  return { needed: reasons.length > 0, reasons };
}

// ---- 本人の返答 ----

type Choice = 'merge' | 'fix' | 'close' | 'review' | 'confirm';

const OPTIONS: Record<LandingReason, { label: string; choice: Choice }[]> = {
  merge: [
    { label: 'マージする', choice: 'merge' },
    { label: '直してほしい点を書く', choice: 'fix' },
    { label: 'マージしないで終える', choice: 'close' },
  ],
  merge_head: [
    { label: 'もう一度レビューさせる', choice: 'review' },
    { label: 'そのまま確認する', choice: 'confirm' },
  ],
  merge_blocked: [
    { label: '直してほしい点を書く', choice: 'fix' },
    { label: 'マージしないで終える', choice: 'close' },
  ],
};

/** 当てはまらない返答は、何も起こさない側（直す、再レビュー）に倒す */
const FALLBACK: Record<LandingReason, Choice> = {
  merge: 'fix',
  merge_head: 'review',
  merge_blocked: 'fix',
};

/**
 * 返答の 1 行目が、アプリが送る「番号. 選択肢の名前」か、番号だけのときに、その選択肢。
 * 先頭が合うだけの文（「1 は不安なので…」「マージするのは来週まで」）は、取り消しや保留かもしれないので読まない。
 * rest は 1 行目より後の、本人が書いた文（アプリが補足として足す分。コードの囲みは除く）
 */
function readReply(
  reason: LandingReason,
  text: string,
): { at?: number; rest: string } {
  const [first = '', ...others] = text.trim().split('\n');
  const head = first.trim().replace(/（推奨）$/, '');
  const at = OPTIONS[reason].findIndex(
    (o, i) => head === String(i + 1) || head === `${i + 1}. ${o.label}`,
  );
  const rest = others
    .filter((l) => !/^`{3,}\s*$/.test(l))
    .join('\n')
    .trim();
  return at < 0 ? { rest: text.trim() } : { at, rest };
}

export function parseLandingReply(reason: LandingReason, text: string): Choice {
  const { at, rest } = readReply(reason, text);
  if (at === undefined) return FALLBACK[reason];
  const choice = (OPTIONS[reason][at] as { choice: Choice }).choice;
  // マージは取り返せない。補足が付いているなら、補足に従って直す側に倒す
  return choice === 'merge' && rest ? 'fix' : choice;
}

// ---- 着地 ----

export type LandingResult =
  /** ステージを done にする。note は完了のログに添える、何が起きたか */
  | { kind: 'done'; note: string; merged?: true }
  | {
      kind: 'consult';
      reason: LandingReason;
      escalation: Escalation;
      /** 確認が見せたコミット。本人が「マージする」と答えたら、これにだけマージする */
      head?: string;
    }
  /** conflict: コンフリクトを自分で直しに戻るとき（本人の指摘で直すときは無い）。この実行は、直し終わるまで repo の着地の順番を持ち続ける（仕様書 7.3） */
  | { kind: 'fix'; note: string; conflict?: true }
  | { kind: 'review'; note: string }
  /** CI が終わっていない、または GitHub がマージできるかをまだ判定していない。聞かずに、次の実行で続きから評価する。画面が待っている理由を言い分けるため、waitFor を持つ */
  | { kind: 'wait'; note: string; waitFor: 'ci' | 'mergeable' };

export interface LandingContext {
  signal: AbortSignal;
  checkMergeConfig(): void;
  ref: TicketRef;
  branch: string;
  baseBranch: string;
  autonomy: Autonomy;
  workflow: Workflow;
  workspace: string;
  owner: string;
  comments: TicketComment[];
  tracker: Tracker;
  workspaces: Pick<Workspaces, 'rootClone'>;
  /** 同じ repo の共有クローンを触る git 操作（fetch、worktree の追加と削除、hop rm）を、ほかの実行と重ねないための鍵 */
  gitLock: <T>(fn: () => Promise<T>, signal?: AbortSignal) => Promise<T>;
  /** gh、hop を呼ぶ。git は git を通す */
  exec: Exec;
  git: Gits;
  /**
   * verify のチェックアウト（承認した sha、つまりエージェントが書いたコードが入っている）で、after_create と merge.verify を
   * サンドボックスの中で順に動かす。同じ scratch を共有する
   */
  runSandboxed: (steps: SandboxedStep[], cwd: string) => Promise<string>;
  /** 確認用のコピーを作る親のディレクトリ（TWIN_HOME の下）。一時ディレクトリは、サンドボックスのエージェントも書ける */
  verifyRoot: string;
  /** 分身の本体が、レビューのコメントと一緒に残した承認の記録（TWIN_HOME の state/approvals.jsonl） */
  approvals: ApprovalRecord[];
  /** 分身の本体が出した確認の記録（state/consultations.jsonl）と、アプリで答えた返答の記録（state/answers.jsonl） */
  consultations: ConsultationRecord[];
  answers: AnswerRecord[];
  /** 分身の本体が残した、コンフリクトを直しに戻った記録（state/conflicts.jsonl）と、作業用のコピーと PR がずれた記録（state/unpushed.jsonl）。「マージする」の持ち越しの証拠（core/merge-carryover.ts） */
  conflicts: ConflictRecord[];
  onConflict: (record: ConflictRecord) => void;
  unpushed: UnpushedRecord[];
  /** 本人が実行を止めた印（state/answer-marks.jsonl の stopped）。止めたあとは持ち越さない */
  stops: StopRecord[];
  /** いまの時刻（ms）。テストで差し替える */
  now?: () => number;
  /** 確認コマンドが通ったコミット（state/verified.jsonl）。同じコミットでは、依存の入れ直しからやり直さない */
  verified: VerifiedRecord[];
  onVerified: (record: VerifiedRecord) => void;
  /** テスト用に差し替えられる待ち */
  sleep?: (ms: number) => Promise<void>;
  log: (kind: 'info' | 'error', text: string) => void;
  /** 本人の、直近のマージの確認への返答（あれば）。fromApp: アプリから送った返答か（記録と合うか） */
  reply?: {
    reason: LandingReason;
    text: string;
    head?: string;
    fromApp: boolean;
    /** 答えた確認と、本人の返答のコメントの id（持ち越しの証拠に残す） */
    consultationId?: number;
    answerId?: number;
  };
}

/** 確認コマンド（merge.verify）が通ったコミット。失敗は残さない（直さずに再実行したときは、もう一度動かす） */
export interface VerifiedRecord {
  ticket: string;
  head: string;
  verify: string;
}

/** 分身の本体が確認のコメントを書くたびに残す記録。確認の印も、本人のアカウントで誰でも（エージェントも）書ける */
export interface ConsultationRecord {
  ticket: string;
  commentId: number;
  reason: string;
  head?: string;
  /** 分身が先に許可を求めた操作を含む確認のとき、そのステージと、依頼ごとの入力の SHA-256（core/permission-requests.ts） */
  stage?: string;
  requested?: string[];
  /** 依頼の上限のため聞かなかった依頼の入力の SHA-256。「この操作なしで続ける」と答えたら、断った扱いにする */
  skipped?: string[];
  /** 「この操作なしで続ける」の選択肢の番号。本人の答え（AnswerRecord.option）がこの番号なら、断ったことになる */
  declineOption?: number;
  /** 相談が見せた操作の入力（正規化した JSON）。公開コメントにはコマンドの文字を書かないので、アプリは全文をここから出す */
  operations?: { n: number; tool: string; input: string; sha256: string }[];
  /** 書いた選択肢の文面（読み戻した順）。コメントが書き換えられていないかを、文での返答が確かめる（core/reply-routing.ts） */
  labels?: string[];
  /** 止めた操作の種類（ガードの判定。止めた操作を見せる相談だけ）。「PR を作って続ける」が、PR の作成だけの相談かを見分けるのに使う */
  kinds?: string[];
}

/**
 * アプリが本人の返答を書くたびに残す記録。GitHub に直接書いた返答は、ここに無い。
 * コメントの id は投稿のあとでしか分からないので、投稿の前に「途中」の記録（pendingId、text、at）を書き、
 * 投稿のあとに id を付けた記録（同じ pendingId）を書く。旧版の途中のまま残った記録は、書いた直後の同じ文面の返信を、アプリの答えとして扱う
 */
export interface AnswerRecord {
  ticket: string;
  commentId?: number;
  consultationCommentId?: number;
  /** 本人が答えた選択肢の番号（その相談の選択肢の行に答えた文が一致したとき）。方針を書いた答えなどには無い */
  option?: number;
  pendingId?: string;
  requireCommentId?: true;
  text?: string;
  at?: string;
}

/** 途中の記録から、この時間のあいだに本人のアカウントで書かれた同じ文面の返信を、アプリの答えとみなす（時計のずれの分を前に足す） */
const PENDING_WINDOW_MS = 10 * 60 * 1000;
const CLOCK_SKEW_MS = 2 * 60 * 1000;

export interface LandingRecords {
  ticket: string;
  consultations: ConsultationRecord[];
  answers: AnswerRecord[];
}

/** 分身の本体がレビューのコメントを書くたびに残す記録。コメントの印は本人のアカウントで誰でも（エージェントも）書けるので、承認はこちらと突き合わせる */
export interface ApprovalRecord {
  ticket: string;
  commentId: number;
  gate: string;
  verdict: string;
  head?: string;
  human_review?: string;
  /** 承認したときにあった PR の番号。結びついた承認は、ほかの番号の PR には使わない（閉じた PR の承認が、同じコミットの新しい PR に移らない）。PR がまだ無かったときは無い */
  pr?: number;
}

/**
 * 承認の記録が、この PR に使えるか。PR の番号に結びついた記録は、同じ番号の PR にだけ使える。
 * 結びついていない記録（承認のときに PR が無かった）は、assist だけ使える（assist は、承認のあとに PR を出すため）。
 * assist 以外は、承認のときに PR があるので、結びついていない記録は使わない
 */
const approvalFitsPr = (
  r: ApprovalRecord,
  pr: number,
  autonomy: Autonomy,
): boolean => (r.pr === undefined ? autonomy === 'assist' : r.pr === pr);

interface ReviewInfo {
  head?: string;
  humanReview?: string;
  reason: string;
  lookAt: LookAtPlace[];
}

/** 確認の印が、分身の本体が残した記録のとおりか。コメントを書き換えて理由やコミットを変えても、記録とは食い違う */
const consultationRecorded = (rec: LandingRecords, c: TicketComment): boolean =>
  rec.consultations.some(
    (r) =>
      r.ticket === rec.ticket &&
      r.commentId === c.id &&
      r.reason === c.marker?.attrs.reason &&
      (r.head ?? '') === (c.marker?.attrs.head ?? ''),
  );

/** 最後の確認。マージの確認は、記録にあるものだけ（記録に無いものは無視する） */
export function lastTrustedEscalation(
  comments: TicketComment[],
  owner: string,
  rec: LandingRecords,
  log?: LandingContext['log'],
): TicketComment | undefined {
  return comments
    .filter((c) => c.author === owner && c.marker?.kind === 'escalation')
    .filter((c) => {
      if (
        !isLandingReason(c.marker?.attrs.reason) ||
        consultationRecorded(rec, c)
      )
        return true;
      log?.(
        'info',
        `記録に無いマージの確認の印を無視しました（コメント ${c.id}）`,
      );
      return false;
    })
    .at(-1);
}

/**
 * 最後の確認がマージの確認で、本人がそれに答え、その後に分身が別のステージを進めていなければ、その返答。
 * 結果共有をやり直さずに、答えに従って着地するために使う。
 * マージの確認は、記録にあるものだけを読む（無いものは無視して、着地が確認を出し直す）。
 * fromApp: 最後の返信が、アプリが送って記録した、その確認への返答か
 */
export function landingAnswer(
  comments: TicketComment[],
  owner: string,
  rec: LandingRecords,
  log?: LandingContext['log'],
): LandingContext['reply'] {
  const escalation = lastTrustedEscalation(comments, owner, rec, log);
  const reason = escalation?.marker?.attrs.reason;
  if (!escalation || !isLandingReason(reason)) return undefined;
  const after = comments.slice(comments.indexOf(escalation) + 1);
  if (
    after.some(
      (c) =>
        c.author === owner &&
        (c.marker?.kind === 'stage' || c.marker?.kind === 'review'),
    )
  )
    return undefined;
  // 取り消す返答が後から来ることがある。読むのは最後の 1 件だけ
  const last = after.findLast((c) => !c.byTwin && c.author === owner);
  if (!last) return undefined;
  const text = last.body.trim();
  const sent = Date.parse(last.createdAt);
  return {
    reason,
    text,
    head: escalation.marker?.attrs.head,
    consultationId: escalation.id,
    answerId: last.id,
    fromApp: rec.answers.some(
      (a) =>
        a.ticket === rec.ticket &&
        a.consultationCommentId === escalation.id &&
        (a.commentId === last.id ||
          // 投稿のあとの記録が書かれなかったもの（途中の記録だけが残っている）
          (!a.requireCommentId &&
            a.pendingId !== undefined &&
            a.commentId === undefined &&
            a.text === text &&
            !rec.answers.some(
              (d) => d.pendingId === a.pendingId && d.commentId !== undefined,
            ) &&
            sent >= Date.parse(a.at ?? '') - CLOCK_SKEW_MS &&
            sent <= Date.parse(a.at ?? '') + PENDING_WINDOW_MS)),
    ),
  };
}

/** 印が、分身の本体が残した記録のとおりか。コメントを書き換えて印を変えても、記録とは食い違う */
const recordMatches = (
  r: ApprovalRecord,
  c: TicketComment,
  ticket: string,
): boolean =>
  r.ticket === ticket &&
  r.commentId === c.id &&
  r.gate === c.marker?.attrs.gate &&
  r.verdict === c.marker?.attrs.verdict &&
  (r.head ?? '') === (c.marker?.attrs.head ?? '') &&
  (r.human_review ?? '') === (c.marker?.attrs.human_review ?? '');

/**
 * 最新の AI レビュー（⑤）が承認なら、その情報。承認でなければ undefined。
 * 記録に無い、または記録と食い違う印は、無いものとして扱う（ログに残す）
 */
function approvedReview(
  comments: TicketComment[],
  owner: string,
  approvals: ApprovalRecord[],
  ticket: string,
  log: LandingContext['log'],
  pr: number,
  autonomy: Autonomy,
): { review?: ReviewInfo; unrecorded: number } {
  const marked = comments.filter(
    (x) =>
      x.author === owner &&
      x.marker?.kind === 'review' &&
      x.marker.attrs.gate === 'review',
  );
  const recorded = marked.filter((x) =>
    approvals.some(
      (r) => recordMatches(r, x, ticket) && approvalFitsPr(r, pr, autonomy),
    ),
  );
  const unrecorded = marked.length - recorded.length;
  for (const x of marked)
    if (!recorded.includes(x))
      log('info', `記録に無い承認の印を無視しました（コメント ${x.id}）`);
  const c = recorded.at(-1);
  if (!c || c.marker?.attrs.verdict !== 'approve') return { unrecorded };
  const detail = parseReviewDetail(c.body);
  return {
    unrecorded,
    review: {
      head: c.marker.attrs.head,
      humanReview: c.marker.attrs.human_review,
      reason: detail?.reason ?? '',
      lookAt: detail?.look_at ?? [],
    },
  };
}

const short = (sha: string) => sha.slice(0, 7);
const tail = (text: string, n = 1500) =>
  text.length > n ? `…${text.slice(-n)}` : text;
async function waitForGitHub({ signal, sleep }: LandingContext, ms: number) {
  signal.throwIfAborted();
  if (!sleep) return delay(ms, undefined, { signal });
  const stopped = Promise.withResolvers<void>();
  const abort = () => stopped.resolve();
  signal.addEventListener('abort', abort, { once: true });
  try {
    await Promise.race([sleep(ms), stopped.promise]);
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

const filesUrl = (repo: string, n: number) =>
  `https://github.com/${repo}/pull/${n}/files`;

const FIX_OPTION: Escalation['options'][number] = {
  label: '直してほしい点を書く',
  consequence: '実装に戻して直します。',
  needs_input: true,
  input_hint: '直してほしい点',
};
const CLOSE_OPTION: Escalation['options'][number] = {
  label: 'マージしないで終える',
  consequence: 'PR は開いたままで、チケットを完了にします。',
};

/** 同じ PR で、分身が自分でコンフリクトを直しに戻る回数の上限。ベースブランチが進むたびに試せるが、際限なく繰り返さない */
export const MAX_CONFLICT_ATTEMPTS = 3;

/**
 * コンフリクトを自分で直しに戻るときの指示。履歴を書き換えない（rebase、force push をしない）よう、ベースブランチを取り込むマージにする。
 * エージェントは remote の参照を更新できないので fetch はさせず、着地が取り込んだ origin/<base> の sha を名指しする
 */
function conflictDirection(
  pr: Pick<PullRequest, 'number'>,
  base: string,
  baseSha: string,
) {
  return `PR #${pr.number} がベースブランチ（${base}）とコンフリクトしていて、マージできません。次の手順で直してください。
1. 作業ブランチに origin/${base}（${short(baseSha)}）を **マージ**する（\`git merge origin/${base}\`）。rebase はしない。force push もしない（push 済みの履歴は書き換えない）
2. コンフリクトは、両側（このブランチとベースブランチ）の変更の意図を残して解消する。どちらかを黙って捨てない
3. このリポジトリの確認（テスト、型、lint など）を動かして通す
4. マージのコミットを普通にコミットして push する
解消できないときだけ、先に \`git merge --abort\` で作業用のコピーをマージの途中のままにしないようにしてから、outcome を "escalate" にして、何が食い違っているかを書く`;
}

/** 試した記録を兼ねる（印の pr と base が、どのコンフリクトを試したかを表す。着地が読む） */
function conflictComment(
  pr: Pick<PullRequest, 'number'>,
  baseBranch: string,
  baseSha: string,
): string {
  return `${marker('conflict', { pr: pr.number, base: baseSha })}
PR #${pr.number} がベースブランチ（${baseBranch}）とコンフリクトしているので、分身が自分で直します。ベースブランチを作業ブランチにマージして解消し、AI レビューをやり直します。${FOOTER}`;
}

export function blockedConsult(
  repo: string,
  pr: Pick<PullRequest, 'number'>,
  headline: string,
  background: string,
): LandingResult {
  return {
    kind: 'consult',
    reason: 'merge_blocked',
    escalation: {
      headline,
      background,
      question: 'どうしますか？',
      options: [FIX_OPTION, CLOSE_OPTION],
      recommended_reason:
        '原因によって直し方が変わるので、勧める案はありません。',
      look_at: [{ title: `PR #${pr.number}`, url: filesUrl(repo, pr.number) }],
    },
  };
}

/** 承認したコミットと PR の先頭が違う（承認のあとにコミットが増えた、または承認の記録が無い）ときの確認 */
export function mergeHeadConsult(i: {
  repo: string;
  pr: Pick<PullRequest, 'number'>;
  /** PR の先頭 */
  head: string;
  approved: string | undefined;
  unrecorded: boolean;
}): LandingResult {
  const { repo, pr, head, approved, unrecorded } = i;
  return {
    kind: 'consult',
    reason: 'merge_head',
    escalation: {
      headline: '承認のあとにコミットが増えています',
      background: approved
        ? `AI レビュアーが承認したのは ${short(approved)} ですが、PR の先頭は ${short(head)} に進んでいます。承認していない変更が入っているので、そのままはマージしません。`
        : unrecorded
          ? `承認の印はありますが、この端末の承認の記録に無いので、本物か確かめられません。PR の先頭（${short(head)}）は承認済みと言えないので、マージしません。`
          : `AI レビュアーが承認したコミットが記録されていないので、PR の先頭（${short(head)}）が承認済みか確かめられません。`,
      question: 'どうしますか？',
      options: [
        {
          label: 'もう一度レビューさせる',
          consequence: 'レビューからやり直し、今のコミットを承認し直します。',
        },
        {
          label: 'そのまま確認する',
          consequence: '今の PR の内容を、あなたが見てマージするかを決めます。',
        },
      ],
      recommended: 1,
      recommended_reason: '承認していない変更が入っているためです。',
      look_at: [
        {
          title: `PR #${pr.number} のコミット`,
          url: `https://github.com/${repo}/pull/${pr.number}/commits`,
        },
      ],
    },
  };
}

/** GitHub に書かれた「マージする」を、マージの許可として読めないとき。同じコミットについて、アプリで答え直してもらう */
export function askInApp(
  repo: string,
  head: string | undefined,
): LandingResult {
  return {
    kind: 'consult',
    reason: 'merge',
    head,
    escalation: {
      headline: 'マージするなら、アプリで答え直してください',
      background:
        'GitHub に書かれた返答では、マージしません（Issue には分身以外も書けるので、マージの許可は、アプリで答えたものだけを読みます）。マージするときは、このアプリの確認の画面で「マージする」を選んでください。',
      question: 'この PR をマージしてよいですか？',
      options: [
        {
          label: 'マージする',
          consequence: '分身がこの PR をマージし、作業用のコピーを片付けます。',
        },
        FIX_OPTION,
        CLOSE_OPTION,
      ],
      recommended_reason:
        '先の確認と同じ内容です。勧める案はありません。見てほしいところは、先の確認に書いてあります。',
      look_at: [],
    },
  };
}

/** `gh pr ready` のあと、CI が走り出すまでの間。すぐ読むと、まだ 1 件も無い */
const READY_SETTLE_MS = 5000;

/**
 * 承認した sha をチェックアウトした、きれいな場所で確認コマンドを動かす。
 * 作業用のコピーには、エージェントが置いたファイルや書き換えた設定が残っているかもしれない
 */
async function verifyInCleanCheckout(
  c: LandingContext,
  sha: string,
  verify: string,
): Promise<string> {
  fs.mkdirSync(c.verifyRoot, { recursive: true });
  c.signal.throwIfAborted();
  const dir = fs.mkdtempSync(path.join(c.verifyRoot, 'v-'));
  let added = false;
  try {
    await c.gitLock(() => {
      c.signal.throwIfAborted();
      return c.git.root(['worktree', 'add', '--detach', dir, sha]);
    }, c.signal);
    added = true;
    c.signal.throwIfAborted();
    // 依存の入れ直しなど、作業用のコピーを作るときの準備も要る（WORKFLOW.md はベースブランチのもの）。
    // 承認したコミットの package.json などを読むので、verify と同じサンドボックスで動かす
    const after = c.workflow.hooks.after_create;
    return await c.runSandboxed(
      [
        ...(after ? [{ script: after, name: 'after_create' }] : []),
        { script: verify },
      ],
      dir,
    );
  } finally {
    if (added)
      await c
        .gitLock(() => c.git.root(['worktree', 'remove', '--force', dir]))
        .catch((error: unknown) =>
          c.log(
            'error',
            `確認用のコピーを片付けられませんでした: ${String(error)}`,
          ),
        );
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function landPullRequest(
  c: LandingContext,
): Promise<LandingResult> {
  const { ref, tracker, exec, workflow, log } = c;
  c.signal.throwIfAborted();
  let confirmed = false;
  let forceReasons: string[] = [];

  if (c.reply) {
    const { reason, text, fromApp } = c.reply;
    let choice = parseLandingReply(reason, text);
    // GitHub に直接書けるのは、本人のアカウントを使うエージェントも同じ。マージの許可は、アプリが記録した返答だけ。
    // 本人は「マージする」と言ったつもりなので、実装に戻して費用をかけず、アプリで答え直してもらう
    if (choice === 'merge' && !fromApp) {
      log(
        'info',
        'マージの許可は、アプリで答えたものだけを読みます。GitHub に直接書かれた「マージする」では、マージしません（アプリで答え直してください）',
      );
      return askInApp(ref.repo, c.reply.head);
    }
    if (readReply(reason, text).at === undefined)
      log(
        'info',
        '返答が選択肢に当てはまらないので、安全な読み方（直す、または再レビュー）にします',
      );
    // PR を読む前に返すので、PR が開いているか閉じているかは言えない（読み取りを増やさない）
    if (choice === 'close')
      return { kind: 'done', note: 'PR はマージしていません' };
    if (choice === 'fix')
      return {
        kind: 'fix',
        note: `本人の指摘（マージの前）: ${readReply(reason, text).rest || text.trim()}`,
      };
    if (choice === 'review')
      return {
        kind: 'review',
        note: '承認のあとにコミットが増えたので、今のコミットをレビューし直してください',
      };
    confirmed = choice === 'merge';
    if (choice === 'confirm')
      forceReasons = [
        '承認のあとに増えたコミットは、AI レビュアーが見ていません',
      ];
  }

  const { pullRequests, errors } = await tracker.listPullRequests(
    [ref.repo],
    c.branch,
  );
  if (errors.length)
    throw new Error(`PR を読めませんでした: ${errors.join(' / ')}`);
  const mine = pullRequests.filter((p) => p.repo === ref.repo);
  const open = mine.filter((p) => p.state === 'open' || p.state === 'draft');
  const merged = mine.find((p) => p.state === 'merged');
  if (!open.length)
    return {
      kind: 'done',
      note: merged
        ? `PR #${merged.number} はマージ済みです`
        : 'PR が無いので、マージはしていません',
    };
  const pr = open[0] as PullRequest;
  if (open.length > 1)
    return blockedConsult(
      ref.repo,
      pr,
      'PR が複数ある',
      `このチケットの作業ブランチに、開いている PR が ${open.length} 件あります（${open.map((p) => `#${p.number}`).join('、')}）。どれをマージするか決められません。`,
    );

  let status: PullStatus = await tracker.getPull(ref.repo, pr.number);
  // 作ったばかりの PR は、GitHub がマージできるかをまだ判定していないことがある
  for (const wait of [1000, 3000]) {
    if (status.mergeable !== null) break;
    await waitForGitHub(c, wait);
    status = await tracker.getPull(ref.repo, pr.number);
  }

  // 向き先が違う PR は、承認も確認も別のブランチに対するもの。エージェントは PR の base を付け替えられるかもしれない
  if (status.base !== c.baseBranch)
    return blockedConsult(
      ref.repo,
      pr,
      'マージ先が違う',
      `PR #${pr.number} のマージ先は ${status.base} で、設定のベースブランチ（${c.baseBranch}）ではありません。そのままはマージしません。`,
    );

  const { review, unrecorded } = approvedReview(
    c.comments,
    c.owner,
    c.approvals,
    ticketId(ref),
    log,
    pr.number,
    c.autonomy,
  );
  // 承認は、あのコミットに対するもの。確認で本人が「マージする」と答えたときは、確認が見せたコミットに対するもの
  const approved =
    c.reply?.head ?? (forceReasons.length ? status.head : review?.head);
  if (!approved || status.head !== approved)
    return mergeHeadConsult({
      repo: ref.repo,
      pr,
      head: status.head,
      approved,
      unrecorded: unrecorded > 0,
    });

  // 本人が先に「マージする」と答え、そのあと分身がコンフリクトを直しただけか（証拠は core/merge-carryover.ts）。
  // 答えを今読んでいる（reply がある）ときは、答えそのものが許可なので、持ち越しは要らない
  const carry: Carryover = c.reply
    ? { applies: false, why: '本人の返答を今読んでいる' }
    : await carryoverWithAncestry(c, ref, pr.number, approved);
  // 持ち越しが効いているはずだった（本人の答えを引き継いだ記録がある）のに使わないときだけ、理由を残す。最初の到着では何も言わない
  if (
    !carry.applies &&
    !c.reply &&
    c.autonomy === 'supervised' &&
    c.conflicts.some(
      (r) => r.ticket === ticketId(ref) && r.pr === pr.number && r.approvedBy,
    )
  )
    log('info', `「マージする」の持ち越しは使いません: ${carry.why}`);

  const local = (await c.git.ticket(['rev-parse', 'HEAD'])).trim();
  if (local !== approved)
    return blockedConsult(
      ref.repo,
      pr,
      '作業用のコピーが PR と違う',
      `作業用のコピーのコミット（${short(local)}）が PR の先頭（${short(approved)}）と違うので、確認コマンドを正しく動かせません。`,
    );
  const dirty = await uncommittedPaths(c.git);
  if (dirty.length)
    return blockedConsult(
      ref.repo,
      pr,
      'コミットしていない変更がある',
      `作業用のコピーに、コミットしていない変更があります（${dirty.slice(0, 10).join('、')}${dirty.length > 10 ? ' など' : ''}）。承認した内容と違うものが混ざっているかもしれないので、マージしません。`,
    );
  if (status.mergeable === false) {
    const conflictBlocked = (background: string) =>
      blockedConsult(
        ref.repo,
        pr,
        'マージできない状態',
        `PR #${pr.number} は、ベースブランチとコンフリクトしているなどで、そのままではマージできません。${background}`,
      );
    // assist は PR を出さない任せ方で、PR があるのは本人が作らせたときだけ。本人の知らないところでコードを動かさない
    if (c.autonomy === 'assist') return conflictBlocked('');
    const attempts = c.comments.filter(
      (m) =>
        m.byTwin &&
        m.marker?.kind === 'conflict' &&
        m.marker.attrs.pr === String(pr.number),
    );
    if (attempts.length >= MAX_CONFLICT_ATTEMPTS)
      return conflictBlocked(
        `分身は、この PR のコンフリクトを自分で直しに ${MAX_CONFLICT_ATTEMPTS} 回戻りましたが、まだ直っていません。`,
      );
    const base = await tracker.getBranchSha(ref.repo, c.baseBranch);
    if (attempts.some((m) => m.marker?.attrs.base === base))
      return conflictBlocked(
        '分身は一度、自分で直すために実装へ戻りましたが、まだコンフリクトが残っています。',
      );
    // エージェントは remote の参照を更新できない。こちらで取り込んでおかないと、古い origin/<base> をマージして試行が無駄になる
    await c.gitLock(() => {
      c.signal.throwIfAborted();
      return c.git
        .root(['fetch', 'origin', c.baseBranch])
        .catch((error: unknown) =>
          log('error', `fetch できませんでした: ${String(error)}`),
        );
    }, c.signal);
    c.signal.throwIfAborted();
    const have = (
      await c.git.root(['rev-parse', `origin/${c.baseBranch}`]).catch(() => '')
    ).trim();
    if (have !== base)
      return conflictBlocked(
        `ベースブランチ（${c.baseBranch}）の最新（${short(base)}）を作業用のコピーに取り込めなかったので、分身は直しに戻っていません。`,
      );
    // 試した記録は、直す前に書く。書けなければここで落ちるので、記録なしに何度も試すことはない
    c.signal.throwIfAborted();
    const posted = await tracker.comment(
      ref,
      conflictComment(pr, c.baseBranch, base),
    );
    // 持ち越しの証拠。いま本人の「マージする」を読んでいるか、前のコンフリクトから持ち越しているときだけ、その返答を引き継ぐ
    const approvedBy =
      confirmed && c.reply?.consultationId && c.reply.answerId
        ? { consultation: c.reply.consultationId, answer: c.reply.answerId }
        : carry.applies
          ? { consultation: carry.consultation, answer: carry.answer }
          : undefined;
    c.onConflict({
      ticket: ticketId(ref),
      pr: pr.number,
      commentId: posted.id,
      base,
      head: status.head,
      at: new Date((c.now ?? Date.now)()).toISOString(),
      ...(approvedBy ? { approvedBy } : {}),
    });
    return {
      kind: 'fix',
      note: conflictDirection(pr, c.baseBranch, base),
      conflict: true,
    };
  }
  // 判定が終わっていないだけなので、本人には聞かない。同じ兄弟のマージのあとは毎回こうなる。CI 待ちと同じく、次の実行が最初から評価する
  if (status.mergeable === null) {
    log(
      'info',
      `PR #${pr.number} がマージできるか、GitHub がまだ判定していません。判定が終わるのを待っています`,
    );
    return {
      kind: 'wait',
      note: 'GitHub の判定を待っています',
      waitFor: 'mergeable',
    };
  }

  const verify = workflow.merge.verify;

  // 変更の大きさと触れたパスは、GitHub が数えたもの。ローカルの git の参照は、エージェントが書き換えられる
  const floor = humanReviewFloor(
    {
      lines: status.additions + status.deletions,
      files: status.changedFiles,
    },
    await tracker.getPullFiles(ref.repo, pr.number),
    workflow,
  );

  // 聞くときも、マージするときも ready にする（assist は PR を出さない任せ方で、PR があるのは本人が作らせたときだけなので、本人が決めるまで ready にしない）。
  // draft の間は CI が飛ばされがちなので、チェックは ready にしたあとに読む
  let draft = status.draft;
  // ready の前に、チェックが 1 件でもあったか（skipped や neutral も）。draft のあいだに飛ばされたチェックの代わりに、ready のあとのチェックが走り出すのが遅れても、「無い」と読まないため
  let checksSeen = false;
  if (draft && (confirmed || c.autonomy !== 'assist')) {
    checksSeen = (await tracker.getCheckState(ref.repo, approved)).seen;
    try {
      // gh は作業用のコピーの git を読ませない（--repo で足りる）
      c.signal.throwIfAborted();
      await exec(
        'gh',
        ['pr', 'ready', String(pr.number), '--repo', ref.repo],
        {},
      );
      draft = false;
      await waitForGitHub(c, READY_SETTLE_MS);
    } catch (error) {
      c.signal.throwIfAborted();
      log('error', `PR を ready にできませんでした: ${String(error)}`);
    }
  }
  const state = await tracker.getCheckState(ref.repo, approved);
  c.signal.throwIfAborted();
  const checks = state.checks;
  if (checks === 'failing')
    return blockedConsult(
      ref.repo,
      pr,
      'チェックが失敗している',
      `PR #${pr.number} の GitHub のチェックが失敗しています。`,
    );
  if (
    checks === 'pending' ||
    (checks === 'none' && (checksSeen || state.seen))
  ) {
    log(
      'info',
      checks === 'pending'
        ? 'CI の結果を待っています。終わってから、もう一度実行してください'
        : 'チェックはありましたが、まだ結果が出ていません（飛ばされたものだけ）。CI が走り出すのを待っています',
    );
    return { kind: 'wait', note: 'CI の結果を待っています', waitFor: 'ci' };
  }

  const soft = [
    ...(!verify && checks === 'none'
      ? [
          '確かめる手段が設定されていません（確認コマンドも GitHub のチェックもありません）',
        ]
      : []),
    ...forceReasons,
  ];
  const reviewerNeeds = review?.humanReview !== 'not_needed';
  const humanNeeded = reviewerNeeds || floor.needed || soft.length > 0;

  // dark の「人が見なくてよい」の判断を、持ち越しもそのまま使う（別の写しを持たない）
  const byCriteria = !humanNeeded && (c.autonomy === 'dark' || carry.applies);
  if (confirmed || byCriteria) {
    if (draft)
      return blockedConsult(
        ref.repo,
        pr,
        'PR を ready にできなかった',
        `PR #${pr.number} がまだ draft のままで、マージできません。`,
      );
    // PR のコードを本人の権限で動かすので、本人が見てから（聞く設定のときは答えのあとに）。安い確認（チェック、変更の大きさ）は済んでいる
    if (
      verify &&
      !c.verified.some(
        (v) =>
          v.head === approved &&
          v.verify === verify &&
          v.ticket === ticketId(ref),
      )
    ) {
      try {
        log('info', `マージの前の確認を動かしています（${verify}）`);
        log(
          'info',
          `確認が成功しました: ${tail((await verifyInCleanCheckout(c, approved, verify)).trim(), 600)}`,
        );
        c.signal.throwIfAborted();
        c.onVerified({ ticket: ticketId(ref), head: approved, verify });
      } catch (error) {
        c.signal.throwIfAborted();
        const output = tail(
          String(error instanceof Error ? error.message : error),
        );
        log('error', `マージの前の確認が失敗しました: ${output}`);
        return blockedConsult(
          ref.repo,
          pr,
          'マージ前の確認が失敗した',
          `マージの前に動かす確認コマンド（${verify}）が失敗しました。出力の最後: ${tail(output, 400)}`,
        );
      }
    }
    c.checkMergeConfig();
    c.signal.throwIfAborted();
    try {
      await tracker.mergePull(ref.repo, pr.number, approved, c.signal);
    } catch (error) {
      if (!c.signal.aborted) throw error;
      if (error instanceof CanceledBeforeSend) throw c.signal.reason;
      // 応答が途切れても GitHub でマージが済んでいることがある。
    }
    const actual = await tracker
      .getPull(ref.repo, pr.number)
      .catch((error: unknown) => {
        if (!c.signal.aborted) throw error;
        throw new Error(
          `PR #${pr.number} はマージされている可能性があります。GitHub で確かめてください`,
          { cause: error },
        );
      });
    if (!actual.merged || actual.head !== approved)
      throw new Error(
        `PR #${pr.number} にマージを要求しましたが、承認したコミットのマージを確認できませんでした`,
      );
    const done = {
      kind: 'done',
      merged: true,
      note: `PR #${pr.number} をマージしました`,
    } as const;
    if (c.signal.aborted) return done;
    try {
      await tracker.comment(
        ref,
        mergedComment(pr, approved, {
          repo: ref.repo,
          by: confirmed
            ? 'owner'
            : carry.applies
              ? { approvedHead: carry.approvedHead, head: approved }
              : 'criteria',
          reviewReason: review?.reason ?? '',
          stat: {
            lines: status.additions + status.deletions,
            files: status.changedFiles,
          },
          verified: verify ? `${verify} が成功` : 'GitHub のチェックが成功',
        }),
      );
    } catch (error) {
      if (!c.signal.aborted) throw error;
      return done;
    }
    await cleanup(c);
    return done;
  }

  // 本人に聞く
  return mergeConsult({
    repo: ref.repo,
    pr,
    approved,
    review,
    reviewerNeeds,
    floorReasons: floor.reasons,
    soft,
    sure: !humanNeeded,
    verify,
    carried: carry.applies,
  });
}

/** 本人にマージしてよいかを聞く確認。「マージする」は、本人が答えたあとにだけ動く（shared/reply-policy.ts でも、言葉では選べない） */
/**
 * 持ち越しの証拠が揃っても、「本人が見た先頭 + ベースの取り込み」という前提は、履歴が差し替えられていないことに依る。
 * 作業用のコピーの参照はエージェントが書き換えられるので、GitHub に、本人が見た先頭と取り込んだベースが、今の先頭の祖先かを確かめる。
 * 比べられなければ（呼び出しの失敗を含む）使わない
 */
async function carryoverWithAncestry(
  c: LandingContext,
  ref: TicketRef,
  pr: number,
  head: string,
): Promise<Carryover> {
  const carry = approvedMergeCarryover({
    autonomy: c.autonomy,
    ticket: ticketId(ref),
    pr,
    owner: c.owner,
    head,
    comments: c.comments,
    consultations: c.consultations,
    answers: c.answers,
    conflicts: c.conflicts,
    approvals: c.approvals,
    unpushed: c.unpushed,
    stops: c.stops,
    now: (c.now ?? Date.now)(),
    maxAttempts: MAX_CONFLICT_ATTEMPTS,
  });
  if (!carry.applies) return carry;
  try {
    for (const [what, from] of [
      ['本人が見た先頭', carry.approvedHead],
      ...carry.bases.map((b) => ['取り込んだベース', b] as const),
    ] as const)
      if ((await c.tracker.compareCommits(ref.repo, from, head)) !== 'ahead')
        return {
          applies: false,
          why: `${what}（${short(from)}）が、今の先頭（${short(head)}）の祖先ではない（履歴が差し替えられたかもしれない）`,
        };
  } catch (error) {
    return {
      applies: false,
      why: `履歴のつながりを GitHub に確かめられなかった: ${String(error)}`,
    };
  }
  return carry;
}

export function mergeConsult(i: {
  repo: string;
  pr: Pick<PullRequest, 'number'>;
  approved: string;
  review: ReviewInfo | undefined;
  reviewerNeeds: boolean;
  floorReasons: string[];
  soft: string[];
  /** 人が見なくてよいと、レビュアーも決まりも言っている */
  sure: boolean;
  verify: string | undefined;
  /** 本人が先に「マージする」と答え、そのあと分身がコンフリクトを直した（持ち越しの証拠が揃っている）が、人が見る理由があるので聞く */
  carried?: boolean;
}): LandingResult {
  const {
    repo,
    pr,
    approved,
    review,
    reviewerNeeds,
    floorReasons,
    soft,
    sure,
    verify,
    carried,
  } = i;
  const url = filesUrl(repo, pr.number);
  const reviewerReason = review
    ? review.reason || 'AI レビュアーが人の確認を求めました'
    : 'AI レビューの判定が見つかりません';
  const why = [
    ...(reviewerNeeds ? [reviewerReason] : []),
    ...floorReasons,
    ...soft,
  ];
  const lookAt = [
    ...(review?.lookAt ?? []).map((p) => ({
      title: `${p.file}${p.lines ? `（${p.lines}）` : ''}: ${p.why}`,
      url,
    })),
    // 背景が先頭の理由を書いているときは、残りだけ（同じ文を続けて出さない）
    ...[...floorReasons, ...soft]
      .slice(reviewerNeeds ? 0 : 1)
      .map((title) => ({ title, url })),
  ];
  return {
    kind: 'consult',
    reason: 'merge',
    head: approved,
    escalation: {
      headline: `PR #${pr.number} をマージしてよいか`,
      background: `${
        carried
          ? '先に「マージする」と答えていただきましたが、そのあと分身がコンフリクトを解消して、PR の先頭が変わりました。新しい先頭は、もう一度確かめる必要があります。'
          : ''
      }${
        sure
          ? `AI レビュアーは「人が見なくてよい」と判断し（${review?.reason ?? ''}）、変更の大きさも基準内でした。任せ方の設定で、マージの前に聞くことになっています。`
          : `${HUMAN_NEEDED_LEAD}${why[0]}${why.length > 1 ? `。ほかの理由は、見てほしいものに書きました。` : ''}`
      }${verify ? `マージの前の確認（${verify}）は、PR のコードを動かすので、「マージする」と答えたあとに動かします。` : ''}`,
      question: 'この PR をマージしてよいですか？',
      options: [
        {
          label: 'マージする',
          consequence: '分身がこの PR をマージし、作業用のコピーを片付けます。',
        },
        FIX_OPTION,
        CLOSE_OPTION,
      ],
      ...(sure
        ? {
            recommended: 1,
            recommended_reason:
              'AI レビュアーが人の確認は不要と判断し、変更の大きさと触れたパスも基準内だからです。',
          }
        : {
            recommended_reason:
              '人が見るべき理由があるので、勧める案はありません。見てほしいところを開いて決めてください。',
          }),
      // 理由が背景だけのときも、PR を開く入口は残す
      look_at: lookAt.length
        ? lookAt
        : [{ title: `PR #${pr.number} の変更`, url }],
    },
  };
}

function mergedComment(
  pr: Pick<PullRequest, 'number' | 'url'>,
  sha: string,
  why: {
    repo: string;
    /** carried: 持ち越し。本人が承認した先頭と、マージする先頭（あとで差分を辿るため） */
    by: 'owner' | 'criteria' | { approvedHead: string; head: string };
    /** レビュアー（エージェント）が書いた理由。コメントの印から読み戻した、無害化していない値 */
    reviewReason: string;
    stat: DiffStat;
    verified: string;
  },
): string {
  const criteria = `人の確認は要らないと判断しました。AI レビュアー: ${sanitizeLine(why.reviewReason, { repo: why.repo, max: 400 })}。変更は ${why.stat.lines} 行・${why.stat.files} ファイルで、人が見る決まりのパスには当たりません。確認: ${why.verified}。`;
  const reason =
    why.by === 'owner'
      ? 'あなたの返答（マージする）に従いました。'
      : why.by === 'criteria'
        ? criteria
        : `あなたが先に「マージする」と答え、そのあと分身がコンフリクトを解消しました。もう一度は聞かず、人が見なくてよいときと同じ基準で決めました。${criteria}\n- あなたが承認した先頭: ${short(why.by.approvedHead)}。そのあとの変更: https://github.com/${why.repo}/compare/${why.by.approvedHead}...${why.by.head}`;
  return `${marker('merged', { pr: pr.number, sha })}
### マージしました

PR #${pr.number}（${pr.url}）を ${short(sha)} で squash マージしました。
- ${reason}${FOOTER}`;
}

/** マージ後に作業用のコピーを片付ける。失敗してもマージは済んでいるので、記録だけして続ける */
async function cleanup(
  c: Pick<
    LandingContext,
    'ref' | 'branch' | 'workspaces' | 'gitLock' | 'exec' | 'log' | 'signal'
  >,
): Promise<void> {
  try {
    if (c.signal.aborted) return;
    const root = await c.workspaces.rootClone(c.ref.repo);
    await c.gitLock(async () => {
      if (c.signal.aborted) return;
      await c.exec('hop', ['rm', c.branch], { cwd: root });
      c.log('info', '作業用のコピーを片付けました');
    }, c.signal);
  } catch (error) {
    if (c.signal.aborted) return;
    c.log('error', `作業用のコピーを片付けられませんでした: ${String(error)}`);
  }
}

/** その sha のマージを、分身が本人の許可のもとで行ったと言える記録があるか。承認の記録か、アプリで答えたマージの確認 */
function mergeRecorded(
  c: Pick<
    LandingContext,
    'approvals' | 'consultations' | 'answers' | 'autonomy'
  >,
  ticket: string,
  sha: string,
  pr: number,
): boolean {
  if (
    c.approvals.some(
      (r) =>
        r.ticket === ticket &&
        r.gate === 'review' &&
        r.verdict === 'approve' &&
        r.head === sha &&
        approvalFitsPr(r, pr, c.autonomy),
    )
  )
    return true;
  return c.answers.some(
    (a) =>
      a.ticket === ticket &&
      a.commentId !== undefined &&
      c.consultations.some(
        (k) =>
          k.ticket === ticket &&
          k.commentId === a.consultationCommentId &&
          k.reason === 'merge' &&
          k.head === sha,
      ),
  );
}

/**
 * 前の実行が、マージのあとで（印を書く前に）落ちていたか。PR がマージ済みで、マージの印が無ければ、
 * 分身のマージだと言えるときだけ印を書き、作業用のコピーを片付ける（recorded）。
 * ベースブランチ以外へのマージ、記録の無いコミットのマージは、人が別の場所でしたものかもしれないので、何も書かない（foreign）。
 * 印があれば何もしない（くり返しても同じ）
 */
export async function recordMergeIfMissed(
  c: Pick<
    LandingContext,
    | 'signal'
    | 'ref'
    | 'branch'
    | 'baseBranch'
    | 'owner'
    | 'comments'
    | 'tracker'
    | 'workspaces'
    | 'gitLock'
    | 'exec'
    | 'approvals'
    | 'autonomy'
    | 'consultations'
    | 'answers'
    | 'log'
  >,
): Promise<'none' | 'recorded' | 'foreign'> {
  if (
    c.comments.some((x) => x.author === c.owner && x.marker?.kind === 'merged')
  )
    return 'none';
  const { pullRequests, errors } = await c.tracker.listPullRequests(
    [c.ref.repo],
    c.branch,
  );
  if (errors.length)
    throw new Error(`PR を読めませんでした: ${errors.join(' / ')}`);
  const pr = pullRequests.find((p) => p.state === 'merged');
  if (!pr) return 'none';
  const { head, base } = await c.tracker.getPull(c.ref.repo, pr.number);
  if (
    base !== c.baseBranch ||
    !mergeRecorded(c, ticketId(c.ref), head, pr.number)
  ) {
    c.log(
      'info',
      `PR #${pr.number} はマージ済みですが、分身のマージとは確かめられません（マージ先 ${base}、コミット ${short(head)}${base === c.baseBranch ? '、承認とマージの確認の記録が無い' : `、設定のベースブランチは ${c.baseBranch}`}）。人が別の場所でマージしたものとして、マージの印は書きません`,
    );
    return 'foreign';
  }
  if (c.signal.aborted) return 'none';
  await c.tracker.comment(
    c.ref,
    `${marker('merged', { pr: pr.number, sha: head })}
### マージしました

PR #${pr.number}（${pr.url}）は ${short(head)} でマージ済みです。分身の記録（マージの印）が無かったので、あとから書きました。マージのあとで実行が止まったときは、このようになります。${FOOTER}`,
  );
  await cleanup(c);
  return 'recorded';
}
