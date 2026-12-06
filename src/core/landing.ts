import type { Autonomy, PullRequest, TicketComment } from '../shared/types';
import { marker, type TicketRef } from './domain';
import {
  FOOTER,
  parseReviewDetail,
  type Escalation,
  type LookAtPlace,
} from './prompts';
import type { PullStatus, Tracker } from './tracker';
import type { Workflow } from './workflow';
import type { Exec, Workspaces } from './workspace';

/**
 * 着地（仕様書 7.7）。結果共有のあと、PR をマージするか、本人に聞くかを決める。
 * マージするのは分身の本体だけ（エージェントには gh pr merge を出させない）。
 */

// ---- 人が見る下限（レビュアーの判断とは別に、コードで決める） ----

export interface DiffStat {
  lines: number;
  files: number;
}

/** `git diff --numstat` の出力。バイナリ（`-`）は行数に数えない */
export function parseNumstat(text: string): {
  stat: DiffStat;
  paths: string[];
} {
  const rows = text
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('\t'));
  return {
    stat: {
      lines: rows.reduce(
        (sum, [a, d]) => sum + (Number(a) || 0) + (Number(d) || 0),
        0,
      ),
      files: rows.length,
    },
    paths: rows.map((r) => r.slice(2).join('\t')),
  };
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
  return new RegExp(`^${body}$`).test(file);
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

export type LandingReason = 'merge' | 'merge_head' | 'merge_blocked';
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

export const isLandingReason = (r: string | undefined): r is LandingReason =>
  r === 'merge' || r === 'merge_head' || r === 'merge_blocked';

/** 返答の先頭の番号か選択肢の名前が、何番目の選択肢か。当てはまらなければ undefined */
function matchOption(reason: LandingReason, text: string): number | undefined {
  const options = OPTIONS[reason];
  const t = text.trim();
  const n = /^(\d+)[.．、)）]?(?:\s|$)/.exec(t)?.[1];
  if (n && Number(n) >= 1 && Number(n) <= options.length) return Number(n) - 1;
  const stripped = t.replace(/^\d+[.．、)）]?\s*/, '');
  const at = options.findIndex((o) => stripped.startsWith(o.label));
  return at >= 0 ? at : undefined;
}

export function parseLandingReply(reason: LandingReason, text: string): Choice {
  const at = matchOption(reason, text);
  return at === undefined
    ? FALLBACK[reason]
    : (OPTIONS[reason][at] as { choice: Choice }).choice;
}

/** 返答から、選んだ選択肢の行とコードの囲みを除いた、本人が書いた文 */
function replyNote(reason: LandingReason, text: string): string {
  const lines = text.trim().split('\n');
  const body = (
    matchOption(reason, text) === undefined ? lines : lines.slice(1)
  )
    .filter((l) => !/^`{3,}\s*$/.test(l))
    .join('\n')
    .trim();
  return body || text.trim();
}

// ---- 着地 ----

export type LandingResult =
  /** ステージを done にする。note は完了のログに添える、何が起きたか */
  | { kind: 'done'; note: string }
  | {
      kind: 'consult';
      reason: LandingReason;
      escalation: Escalation;
      /** 確認が見せたコミット。本人が「マージする」と答えたら、これにだけマージする */
      head?: string;
    }
  | { kind: 'fix'; note: string }
  | { kind: 'review'; note: string };

export interface LandingContext {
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
  exec: Exec;
  /** WORKFLOW.md の merge.verify を動かす（作業用のコピーの中で） */
  runScript: (script: string, cwd: string) => Promise<string>;
  log: (kind: 'info' | 'error', text: string) => void;
  /** 本人の、直近のマージの確認への返答（あれば） */
  reply?: { reason: LandingReason; text: string; head?: string };
}

interface ReviewInfo {
  head?: string;
  humanReview?: string;
  reason: string;
  lookAt: LookAtPlace[];
}

/**
 * 最後の確認がマージの確認で、本人がそれに答え、その後に分身が別のステージを進めていなければ、その返答。
 * 結果共有をやり直さずに、答えに従って着地するために使う
 */
export function landingAnswer(
  comments: TicketComment[],
  owner: string,
): LandingContext['reply'] {
  const at = comments.findLastIndex(
    (c) => c.author === owner && c.marker?.kind === 'escalation',
  );
  const escalation = comments[at];
  const reason = escalation?.marker?.attrs.reason;
  if (!escalation || !isLandingReason(reason)) return undefined;
  const after = comments.slice(at + 1);
  if (
    after.some(
      (c) =>
        c.author === owner &&
        (c.marker?.kind === 'stage' || c.marker?.kind === 'review'),
    )
  )
    return undefined;
  const replies = after.filter((c) => !c.byTwin && c.author === owner);
  if (!replies.length) return undefined;
  return {
    reason,
    text: replies.map((r) => r.body.trim()).join('\n\n'),
    head: escalation.marker?.attrs.head,
  };
}

/** 最新の AI レビュー（⑤）が承認なら、その情報。承認でなければ undefined */
function approvedReview(
  comments: TicketComment[],
  owner: string,
): ReviewInfo | undefined {
  const c = comments.findLast(
    (x) =>
      x.author === owner &&
      x.marker?.kind === 'review' &&
      x.marker.attrs.gate === 'review',
  );
  if (!c || c.marker?.attrs.verdict !== 'approve') return undefined;
  const detail = parseReviewDetail(c.body);
  return {
    head: c.marker.attrs.head,
    humanReview: c.marker.attrs.human_review,
    reason: detail?.reason ?? '',
    lookAt: detail?.look_at ?? [],
  };
}

const short = (sha: string) => sha.slice(0, 7);
const tail = (text: string, n = 1500) =>
  text.length > n ? `…${text.slice(-n)}` : text;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

function blockedConsult(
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

export async function landPullRequest(
  c: LandingContext,
): Promise<LandingResult> {
  const { ref, tracker, exec, workflow, log } = c;
  let confirmed = false;
  let forceReasons: string[] = [];

  if (c.reply) {
    const { reason, text } = c.reply;
    const choice = parseLandingReply(reason, text);
    if (matchOption(reason, text) === undefined)
      log(
        'info',
        '返答が選択肢に当てはまらないので、安全な読み方（直す、または再レビュー）にします',
      );
    if (choice === 'close')
      return { kind: 'done', note: 'PR はマージせず、開いたままです' };
    if (choice === 'fix')
      return {
        kind: 'fix',
        note: `本人の指摘（マージの前）: ${replyNote(reason, text)}`,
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
    await sleep(wait);
    status = await tracker.getPull(ref.repo, pr.number);
  }

  const review = approvedReview(c.comments, c.owner);
  // 承認は、あのコミットに対するもの。確認で本人が「マージする」と答えたときは、確認が見せたコミットに対するもの
  const approved =
    c.reply?.head ?? (forceReasons.length ? status.head : review?.head);
  if (!approved || status.head !== approved)
    return {
      kind: 'consult',
      reason: 'merge_head',
      escalation: {
        headline: '承認のあとにコミットが増えています',
        background: approved
          ? `AI レビュアーが承認したのは ${short(approved)} ですが、PR の先頭は ${short(status.head)} に進んでいます。承認していない変更が入っているので、そのままはマージしません。`
          : `AI レビュアーが承認したコミットが記録されていないので、PR の先頭（${short(status.head)}）が承認済みか確かめられません。`,
        question: 'どうしますか？',
        options: [
          {
            label: 'もう一度レビューさせる',
            consequence: 'レビューからやり直し、今のコミットを承認し直します。',
          },
          {
            label: 'そのまま確認する',
            consequence:
              '今の PR の内容を、あなたが見てマージするかを決めます。',
          },
        ],
        recommended: 1,
        recommended_reason: '承認していない変更が入っているためです。',
        look_at: [
          {
            title: `PR #${pr.number} のコミット`,
            url: `https://github.com/${ref.repo}/pull/${pr.number}/commits`,
          },
        ],
      },
    };

  const local = (
    await exec('git', ['rev-parse', 'HEAD'], { cwd: c.workspace })
  ).trim();
  if (local !== approved)
    return blockedConsult(
      ref.repo,
      pr,
      '作業用のコピーが PR と違う',
      `作業用のコピーのコミット（${short(local)}）が PR の先頭（${short(approved)}）と違うので、確認コマンドを正しく動かせません。`,
    );
  if (status.mergeable !== true)
    return blockedConsult(
      ref.repo,
      pr,
      status.mergeable === false ? 'マージできない状態' : 'マージできるか不明',
      status.mergeable === false
        ? `PR #${pr.number} は、ベースブランチとコンフリクトしているなどで、そのままではマージできません。`
        : `PR #${pr.number} がマージできるか、GitHub がまだ判定していません。`,
    );

  const verify = workflow.merge.verify;
  if (verify) {
    try {
      log('info', `マージの前の確認を動かしています（${verify}）`);
      log(
        'info',
        `確認が成功しました: ${tail((await c.runScript(verify, c.workspace)).trim(), 600)}`,
      );
    } catch (error) {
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
  if (pr.checks === 'failing' || pr.checks === 'pending')
    return blockedConsult(
      ref.repo,
      pr,
      pr.checks === 'failing'
        ? 'チェックが失敗している'
        : 'チェックが終わっていない',
      pr.checks === 'failing'
        ? `PR #${pr.number} の GitHub のチェックが失敗しています。`
        : `PR #${pr.number} の GitHub のチェックがまだ終わっていません。終わってからもう一度実行してください。`,
    );

  const { stat, paths } = parseNumstat(
    await exec(
      'git',
      ['diff', '--numstat', '--no-renames', `origin/${c.baseBranch}...HEAD`],
      { cwd: c.workspace },
    ),
  );
  const floor = humanReviewFloor(stat, paths, workflow);
  const soft = [
    ...(!verify && pr.checks === 'none'
      ? [
          '確かめる手段が設定されていません（確認コマンドも GitHub のチェックもありません）',
        ]
      : []),
    ...forceReasons,
  ];
  const reviewerNeeds = review?.humanReview !== 'not_needed';
  const humanNeeded = reviewerNeeds || floor.needed || soft.length > 0;

  if (confirmed || (c.autonomy === 'dark' && !humanNeeded)) {
    if (status.draft)
      await exec('gh', ['pr', 'ready', String(pr.number), '--repo', ref.repo], {
        cwd: c.workspace,
      });
    await tracker.mergePull(ref.repo, pr.number, approved);
    if (!(await tracker.getPull(ref.repo, pr.number)).merged)
      throw new Error(
        `PR #${pr.number} をマージしましたが、マージ済みと確認できませんでした`,
      );
    await tracker.comment(
      ref,
      mergedComment(pr, approved, {
        byOwner: confirmed,
        reviewReason: review?.reason ?? '',
        stat,
        verified: verify ? `${verify} が成功` : 'GitHub のチェックが成功',
      }),
    );
    await cleanup(c);
    return { kind: 'done', note: `PR #${pr.number} をマージしました` };
  }

  // 本人に聞く。assist は PR を出す前に聞く決まりなので、ready にはしない
  if (c.autonomy !== 'assist' && status.draft)
    await exec('gh', ['pr', 'ready', String(pr.number), '--repo', ref.repo], {
      cwd: c.workspace,
    }).catch((error: unknown) =>
      log('error', `PR を ready にできませんでした: ${String(error)}`),
    );
  const url = filesUrl(ref.repo, pr.number);
  const reviewerReason = review
    ? review.reason || 'AI レビュアーが人の確認を求めました'
    : 'AI レビューの判定が見つかりません';
  const why = [
    ...(reviewerNeeds ? [reviewerReason] : []),
    ...floor.reasons,
    ...soft,
  ];
  const sure = !humanNeeded;
  return {
    kind: 'consult',
    reason: 'merge',
    head: approved,
    escalation: {
      headline: `PR #${pr.number} をマージしてよいか`,
      background: sure
        ? `AI レビュアーは「人が見なくてよい」と判断し（${review?.reason ?? ''}）、変更の大きさも基準内でした。任せ方の設定で、マージの前に聞くことになっています。`
        : `分身は、人が見たほうがよいと判断しました。${why[0]}${why.length > 1 ? `。ほかの理由は、見てほしいものに書きました。` : ''}`,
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
              'AI レビュアーが人の確認は不要と判断し、変更の大きさと触れたパスも基準内で、確認も通っているためです。',
          }
        : {
            recommended_reason:
              '人が見るべき理由があるので、勧める案はありません。見てほしいところを開いて決めてください。',
          }),
      look_at: [
        ...(review?.lookAt ?? []).map((p) => ({
          title: `${p.file}${p.lines ? `（${p.lines}）` : ''}: ${p.why}`,
          url,
        })),
        ...[...floor.reasons, ...soft].map((title) => ({ title, url })),
        ...(!sure || (review?.lookAt.length ?? 0) > 0
          ? []
          : [{ title: `PR #${pr.number} の変更`, url }]),
      ],
    },
  };
}

function mergedComment(
  pr: Pick<PullRequest, 'number' | 'url'>,
  sha: string,
  why: {
    byOwner: boolean;
    reviewReason: string;
    stat: DiffStat;
    verified: string;
  },
): string {
  const reason = why.byOwner
    ? 'あなたの返答（マージする）に従いました。'
    : `人の確認は要らないと判断しました。AI レビュアー: ${why.reviewReason}。変更は ${why.stat.lines} 行・${why.stat.files} ファイルで、人が見る決まりのパスには当たりません。確認: ${why.verified}。`;
  return `${marker('merged', { pr: pr.number, sha })}
### マージしました

PR #${pr.number}（${pr.url}）を ${short(sha)} で squash マージしました。
- ${reason}${FOOTER}`;
}

/** マージ後に作業用のコピーを片付ける。失敗してもマージは済んでいるので、記録だけして続ける */
async function cleanup(c: LandingContext): Promise<void> {
  try {
    const root = await c.workspaces.rootClone(c.ref.repo);
    await c.exec('hop', ['rm', c.branch], { cwd: root });
    c.log('info', '作業用のコピーを片付けました');
  } catch (error) {
    c.log('error', `作業用のコピーを片付けられませんでした: ${String(error)}`);
  }
}
