import {
  blockedSentence,
  currentEscalation,
  escalationAsk,
  parseEscalation,
} from '../shared/escalation';
import { answeredFor } from '../shared/answered';
import { DEFAULT_KINDS, kindName, type KindDef } from '../shared/definitions';
import {
  STAGE_LABEL,
  type RunEvent,
  type RunState,
  type Ticket,
  type TicketComment,
} from '../shared/types';

/**
 * 「分身に聞く」でモデルに渡す材料を、本体が作る。モデルには GitHub を読ませない。
 *
 * 入れてよいのは、アプリがすでに信じている文字だけ:
 * - 本人が作った Issue の題と本文（他人が作った Issue は、番号・段階・状態だけで、題も本文も入れない）
 * - 本人（gh のログインユーザー）が書いたコメント（他人のコメントは捨てる）
 * - 分身自身の記録（実行の記録）
 * 公開リポジトリでは他人も Issue とコメントを書けるので、ここでも落とす（orchestrator の getComments と同じ規則）
 */

export const CHAT_CONTEXT_MAX_CHARS = 24_000;
/** 一覧に載せるチケットの数。更新が新しい順 */
export const CHAT_MAX_TICKETS = 40;
/** 質問が触れたチケットの詳細を付ける数 */
export const CHAT_MAX_MENTIONED = 3;
const LIST_LOG_LINES = 3;
const LIST_LOG_CHARS = 120;
const DETAIL_LOG_LINES = 20;
const DETAIL_LOG_CHARS = 300;
const FIELD_CHARS = 600;
const BODY_CHARS = 1000;
const COMMENT_CHARS = 800;
const DETAIL_COMMENTS = 6;
const TITLE_CHARS = 120;

/** 一覧に載せるチケット（更新が新しい順の先頭 CHAT_MAX_TICKETS 件） */
export const listedTickets = (tickets: readonly Ticket[]): Ticket[] =>
  [...tickets]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, CHAT_MAX_TICKETS);

/** 分身は時刻を読み替えられないので、本人の時計に合わせた形で渡す（UTC のままだと「今日」がずれる） */
const localStamp = (at: string | Date, timeZone: string): string => {
  const d = typeof at === 'string' ? new Date(at) : at;
  if (Number.isNaN(d.getTime())) return String(at);
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(d);
};

export interface ChatContextInput {
  now: Date;
  /** 時刻を書くときのタイムゾーン。省くと、動いている Mac の設定 */
  timeZone?: string;
  /** gh のログインユーザー */
  viewer: string;
  /** 動いている、または順番を待っている実行 */
  active?: RunState['active'];
  /** アプリが知っているチケットすべて */
  tickets: Ticket[];
  /** 質問が触れたチケット */
  mentioned: Ticket[];
  /** 読んだコメント（全員分のまま。ここで本人のものだけに絞る） */
  comments: ReadonlyMap<string, TicketComment[]>;
  /** チケットごとの実行の記録 */
  runLogs: ReadonlyMap<string, RunEvent[]>;
  /** コメントを読めなかったチケットの id（相談と成果が材料に無い理由を、答えに言わせるため） */
  unreadable?: string[];
  /** いま定義されている種類（definitions.yaml）。省くと既定 */
  kinds?: readonly KindDef[];
  maxChars?: number;
}

const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s*\n\s*/g, ' ').trim();
  const chars = [...flat];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : flat;
};

/** 印、署名、折りたたみ（止めた操作の生のコマンドなど）を除いた本文 */
const readable = (t: string): string =>
  t
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<sub>[\s\S]*?<\/sub>/g, '')
    .replace(/<details>[\s\S]*?<\/details>/g, '');

/** 相談のコメントは見出しだけ（中身は、いまの相談として別に渡す）。ほかは本文 */
const commentText = (c: TicketComment): string =>
  c.marker?.kind === 'escalation'
    ? `相談: ${parseEscalation(c.body).headline}`
    : readable(c.body);

const ids = (
  active: RunState['active'] | undefined,
  phase: 'running' | 'queued',
): string =>
  active
    ?.filter((a) => a.phase === phase)
    .map((a) => a.ticket)
    .join('、') || 'なし';

const finished = (t: Ticket): boolean =>
  t.stage === 'done' || t.state === 'closed';

type Status =
  | '実行中'
  | '順番待ち'
  | 'あなたの判断待ち'
  | '返事済み・止まっている'
  | '完了'
  | '止まっている';

/** 本人の答えを投稿済みの返答待ち（動いていない）は、判断待ちではなく、返事済みで止まっているものと言う。いまの相談が読めていれば、答えた相談と同じときだけ */
function statusOf(
  t: Ticket,
  active: RunState['active'] | undefined,
  escalationId?: number,
): Status {
  if (finished(t)) return '完了';
  const run = active?.find((a) => a.ticket === t.id);
  if (run) return run.phase === 'queued' ? '順番待ち' : '実行中';
  if (!t.needsHuman) return '止まっている';
  return answeredFor(t, escalationId)
    ? '返事済み・止まっている'
    : 'あなたの判断待ち';
}

const ownComments = (
  all: TicketComment[] | undefined,
  viewer: string,
): TicketComment[] => (all ?? []).filter((c) => c.author === viewer);

/**
 * 実行の記録のうち、材料に入れてよい種類。文が、本体の確かな値だけで組まれているものに限る:
 * - stage（「<段階>を進めています」など）と done: 段階の名前と固定の文
 * - escalated: 文は「本人に確認: <見出し>」で、見出しはエージェントの文。ここでは固定の文に置き換える
 *   （判断待ちの相談の見出しは、本人のアカウントのコメントから別に渡している）
 * agent（エージェントの自由な文。Web ページや他人の PR の文を引くことがある）、error（コマンドの出力）、
 * info（作業場所や WORKFLOW 由来の文）、tool、denied（生のコマンド）は入れない
 */
const LOG_TEXT: Partial<Record<RunEvent['kind'], (text: string) => string>> = {
  stage: (t) => t,
  done: (t) => t,
  escalated: () => '本人に確認を求めました',
};

function logLines(
  events: RunEvent[] | undefined,
  lines: number,
  chars: number,
): string[] {
  return (events ?? [])
    .flatMap((e) => {
      const text = LOG_TEXT[e.kind];
      return text ? [{ e, text: text(e.text) }] : [];
    })
    .slice(-lines)
    .map(({ e, text }) => `    - ${e.at} [${e.kind}] ${clip(text, chars)}`);
}

function ticketHead(
  t: Ticket,
  status: Status,
  own: boolean,
  kinds: readonly KindDef[],
): string {
  const parts = [
    `- ${t.id}`,
    own
      ? `「${clip(t.title, TITLE_CHARS)}」`
      : '（他人が作った Issue。題と本文は渡していません）',
    t.kind ? `種類: ${kindName(kinds, t.kind)}` : '種類: 未判定',
    `段階: ${STAGE_LABEL[t.stage]}`,
    `状態: ${status}`,
    `更新: ${t.updatedAt}`,
  ];
  return parts.join(' / ');
}

const statusIn = (i: ChatContextInput, t: Ticket): Status =>
  statusOf(
    t,
    i.active,
    currentEscalation(ownComments(i.comments.get(t.id), i.viewer))?.id,
  );

function listEntry(i: ChatContextInput, t: Ticket): string {
  const own = t.author === i.viewer;
  const status = statusIn(i, t);
  const lines = [ticketHead(t, status, own, i.kinds ?? DEFAULT_KINDS)];
  if (!own) return lines.join('\n');
  const ask =
    status === 'あなたの判断待ち'
      ? escalationAsk(ownComments(i.comments.get(t.id), i.viewer))
      : undefined;
  if (ask?.headline) {
    lines.push(`    聞かれていること: ${clip(ask.headline, FIELD_CHARS)}`);
    if (ask.recommended)
      lines.push(`    おすすめ: ${clip(ask.recommended, FIELD_CHARS)}`);
    if (ask.reason) lines.push(`    相談の種類: ${ask.reason}`);
  }
  lines.push(...logLines(i.runLogs.get(t.id), LIST_LOG_LINES, LIST_LOG_CHARS));
  return lines.join('\n');
}

function detailEntry(i: ChatContextInput, t: Ticket): string {
  const own = t.author === i.viewer;
  const status = statusIn(i, t);
  const lines = [
    `## 詳細: ${ticketHead(t, status, own, i.kinds ?? DEFAULT_KINDS).replace(/^- /, '')}`,
  ];
  if (!own) return lines.join('\n');
  if (t.body.trim())
    lines.push(`Issue の本文（本人が書いたもの）: ${clip(t.body, BODY_CHARS)}`);

  const comments = ownComments(i.comments.get(t.id), i.viewer);
  const esc = currentEscalation(comments);
  if (esc && status === 'あなたの判断待ち') {
    const e = parseEscalation(esc.body);
    lines.push(`いまの相談（${esc.marker?.attrs.reason ?? '種類不明'}）:`);
    lines.push(`  見出し: ${clip(e.headline, FIELD_CHARS)}`);
    if (e.background) lines.push(`  背景: ${clip(e.background, FIELD_CHARS)}`);
    if (e.question) lines.push(`  質問: ${clip(e.question, FIELD_CHARS)}`);
    for (const o of e.options)
      lines.push(
        `  選択肢 ${o.number}${o.recommended ? '（推奨）' : ''}: ${clip(o.text, FIELD_CHARS)}${o.consequence ? ` → 選ぶと: ${clip(o.consequence, FIELD_CHARS)}` : ''}`,
      );
    if (e.recommendedReason)
      lines.push(`  推奨の理由: ${clip(e.recommendedReason, FIELD_CHARS)}`);
    // 止めた操作の生のコマンドは渡さない（説明の 1 文だけ。古い形式のコメントは、見出しが固定の文なので作り直す）
    if (e.blocked)
      lines.push(
        `  止めた操作: ${clip(blockedSentence(e.blocked, esc.marker?.attrs.reason), FIELD_CHARS)}`,
      );
  }

  const recent = comments.slice(-DETAIL_COMMENTS);
  if (recent.length) {
    lines.push(
      '本人のアカウントで書かれた直近のコメント（分身の成果と本人の返答）:',
    );
    for (const c of recent)
      lines.push(
        `  - ${c.createdAt} [${c.marker?.kind ?? '本人の返答'}] ${clip(commentText(c), COMMENT_CHARS)}`,
      );
  }

  const log = logLines(i.runLogs.get(t.id), DETAIL_LOG_LINES, DETAIL_LOG_CHARS);
  if (log.length) {
    lines.push('実行の記録（新しいものが下）:', ...log);
  }
  return lines.join('\n');
}

/**
 * 材料の文。長すぎるときは、優先の低いほう（一覧の後ろ）から省く。
 * 並びは、前書き、質問が触れたチケットの詳細、全チケットの一覧（更新が新しい順）
 */
export function buildChatContext(raw: ChatContextInput): string {
  const zone = raw.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const local = <T extends { updatedAt: string }>(t: T): T => ({
    ...t,
    updatedAt: localStamp(t.updatedAt, zone),
  });
  const input: ChatContextInput = {
    ...raw,
    tickets: raw.tickets.map(local),
    mentioned: raw.mentioned.map(local),
    comments: new Map(
      [...raw.comments].map(([id, list]) => [
        id,
        list.map((c) => ({ ...c, createdAt: localStamp(c.createdAt, zone) })),
      ]),
    ),
    runLogs: new Map(
      [...raw.runLogs].map(([id, list]) => [
        id,
        list.map((e) => ({ ...e, at: localStamp(e.at, zone) })),
      ]),
    ),
  };
  const max = input.maxChars ?? CHAT_CONTEXT_MAX_CHARS;
  const known = input.tickets;
  const listed = listedTickets(known);
  const mentioned = input.mentioned.slice(0, CHAT_MAX_MENTIONED);

  const head = [
    `現在時刻: ${localStamp(input.now, zone)}（${zone}）`,
    `以下の時刻はすべて ${zone} の時刻`,
    `本人: ${input.viewer}`,
    `実行中: ${ids(input.active, 'running')}`,
    `順番待ち（空きが出たら始まる）: ${ids(input.active, 'queued')}`,
    `アプリが知っているチケット: ${known.length} 件`,
  ].join('\n');

  const blocks = [
    ...mentioned.map((t) => detailEntry(input, t)),
    `## チケット一覧（更新が新しい順。${listed.length} 件）`,
    ...listed.map((t) => listEntry(input, t)),
  ];

  const out = [head];
  let used = head.length;
  let omitted = 0;
  for (const b of blocks) {
    if (used + b.length + 1 > max) {
      omitted++;
      continue;
    }
    out.push(b);
    used += b.length + 1;
  }
  if (known.length > listed.length)
    out.push(`（一覧には新しい ${listed.length} 件だけを載せています）`);
  const unloaded = mentioned.filter((t) => !listed.some((l) => l.id === t.id));
  if (unloaded.length)
    out.push(
      `（一覧の新しい ${listed.length} 件より古いため、実行の記録を読み込んでいないチケット: ${unloaded.map((t) => t.id).join(', ')}）`,
    );
  if (input.unreadable?.length)
    out.push(
      `（GitHub のコメントを読めなかったため、相談と成果が材料に無いチケット: ${input.unreadable.join(', ')}）`,
    );
  if (omitted) out.push(`（長さの都合で ${omitted} 件分を省きました）`);
  return out.join('\n');
}
