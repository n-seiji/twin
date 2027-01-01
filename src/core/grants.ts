import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { RecordedOperation } from '../shared/operations';
import type { PermitCall, PermitOffer } from '../shared/permit';
import { escapeForDisplay } from '../shared/printable';
import { STAGE_LABEL, type Stage, type TicketComment } from '../shared/types';
import { marker } from './domain';
import { FOOTER } from './prompts';
import { isGrantableCall } from './self-contained';
import {
  isPermittable,
  type BlockedOperation,
  type EscalationKind,
  type GrantGate,
} from './guard';
import type { TwinHome } from './home';
import type { ConsultationRecord } from './landing';

/**
 * 許可（grant）。本人が、止めた操作の全文を見たうえで「許可する」と答えたとき、その呼び出し 1 件だけを 1 回だけ通す記録（仕様書 9.3.1）。
 *
 * - 許可の中身は、ガードが止めたときに core が残した記録（state/denials.jsonl）からだけ作る。
 *   GitHub のコメントの文面や、画面が送った値（チケット、確認の id、選択肢の番号の他）からは作らない
 * - 許可は state/grants.jsonl に、事象の追記で残す（作った・答えの印が付いた・実行に渡した・使った・失効した）。読むときに畳む。
 *   「使った」は、ガードが通す前に残す（残せなければ通さない）
 * - 許可は、そのチケットとステージの実行に渡した 1 回だけ有効で、その実行が終わると失効する
 * 入力には、本人のコマンドの全文（秘密を含みうる）が入る。ファイルは本人だけが読める（0600）
 */

export const DENIALS_FILE = 'state/denials.jsonl';
export const GRANTS_FILE = 'state/grants.jsonl';

/** 1 回の確認で許可できる操作の数と、1 件の入力の大きさ。本人が全文を読んで決められる範囲に限る */
export const MAX_PERMIT_CALLS = 5;
export const MAX_PERMIT_INPUT_CHARS = 4000;
/** 許可の選択肢の番号。許可できる確認では、選択肢 1 が許可 */
export const PERMIT_OPTION_NUMBER = 1;

/** 記録（denials.jsonl、grants.jsonl）を残す日数。これより古い記録は、書き直すときに捨てる */
export const RECORD_RETENTION_DAYS = 30;

const TOOL_NAME = /^[A-Za-z0-9_.:-]{1,100}$/;

const sortKeys = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sortKeys)
    : v !== null && typeof v === 'object'
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
        )
      : v;

/** キーの順番に依存しない JSON（入力の同一性を比べるための形） */
export const canonicalJson = (value: unknown): string =>
  JSON.stringify(sortKeys(value));

export const sha256Hex = (text: string): string =>
  createHash('sha256').update(text).digest('hex');

/** 止めた操作 1 件（許可の元になる、止めた時点の道具の名前と入力） */
export interface DeniedCall {
  /** 止めた操作の番号（1 始まり。blocked_actions の ref と同じ） */
  n: number;
  kind: EscalationKind;
  tool: string;
  /** 正規化した入力（canonicalJson） */
  input: string;
  sha256: string;
  /** 分身が試す前に求めた操作（止められた操作ではない）。許可の扱いは同じ */
  requested?: true;
}

/** 相談を出すとき（escalate）に core が残す記録。コメントの id は、投稿のあとに分かる */
export interface DenialRecord {
  ticket: string;
  commentId: number;
  /** 確認の印の id（e-...） */
  escalationId: string;
  stage: Stage;
  permitOption: number;
  calls: DeniedCall[];
  at: string;
}

/** ガードが止めた操作のうち、許可の元にできるもの。1 件でも元にできないものがあれば undefined（許可は出さない） */
export function deniedCallsFor(
  ops: BlockedOperation[],
): DeniedCall[] | undefined {
  if (!ops.length || ops.length > MAX_PERMIT_CALLS) return undefined;
  const calls: DeniedCall[] = [];
  for (const [i, op] of ops.entries()) {
    if (
      op.grantable !== true ||
      !isPermittable(op.kind) ||
      op.input === undefined ||
      typeof op.tool !== 'string' ||
      !TOOL_NAME.test(op.tool) ||
      !isGrantableCall(op.tool, op.input)
    )
      return undefined;
    let input: string;
    try {
      input = canonicalJson(op.input);
    } catch {
      return undefined;
    }
    if (input.length > MAX_PERMIT_INPUT_CHARS) return undefined;
    calls.push({
      n: i + 1,
      kind: op.kind,
      tool: op.tool,
      input,
      sha256: sha256Hex(input),
      ...(op.requested ? { requested: true as const } : {}),
    });
  }
  return calls;
}

/** 記録の 1 件が、許可の元として筋が通っているか（種類、道具の名前、入力とハッシュの一致）。偽造・書き換えを弾く */
function validCall(c: unknown, index: number): c is DeniedCall {
  const x = c as Partial<DeniedCall> | null;
  if (
    !x ||
    x.n !== index + 1 ||
    !isPermittable(x.kind) ||
    typeof x.tool !== 'string' ||
    !TOOL_NAME.test(x.tool) ||
    typeof x.input !== 'string' ||
    x.input.length > MAX_PERMIT_INPUT_CHARS ||
    x.sha256 !== sha256Hex(x.input)
  )
    return false;
  try {
    const parsed: unknown = JSON.parse(x.input);
    return (
      parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      canonicalJson(parsed) === x.input &&
      // 偽造・書き換えの記録でも、Bash の単純で固定した 1 コマンド以外は許可の元にしない
      isGrantableCall(x.tool, parsed as Record<string, unknown>)
    );
  } catch {
    return false;
  }
}

function validDenial(r: Partial<DenialRecord> | undefined): r is DenialRecord {
  return (
    !!r &&
    typeof r.ticket === 'string' &&
    Number.isInteger(r.commentId) &&
    typeof r.escalationId === 'string' &&
    typeof r.stage === 'string' &&
    r.permitOption === PERMIT_OPTION_NUMBER &&
    Array.isArray(r.calls) &&
    r.calls.length >= 1 &&
    r.calls.length <= MAX_PERMIT_CALLS &&
    r.calls.every(validCall)
  );
}

/** 本人のコメントで確認の印があり、分身の本体が出した確認の記録（consultations）に同じコメントがあるとき、その記録 */
export function trustedConsultation(
  home: TwinHome,
  ticket: string,
  comment: TicketComment | undefined,
  owner: string,
): ConsultationRecord | undefined {
  if (
    !comment ||
    comment.author !== owner ||
    comment.marker?.kind !== 'escalation'
  )
    return undefined;
  const attrs = comment.marker.attrs;
  return home
    .readJsonl<ConsultationRecord>('state/consultations.jsonl')
    .find(
      (r) =>
        r.ticket === ticket &&
        r.commentId === comment.id &&
        r.reason === attrs.reason,
    );
}

/**
 * いまの確認が見せた操作の全文。公開コメントにはコマンドの文字を書かないので、アプリは、core が相談と一緒に残した記録から出す。
 * 記録の入力とハッシュが食い違うものは出さない。記録が無ければ（別の Mac で出した確認、古い確認）undefined
 */
export function recordedOperationsFor(
  home: TwinHome,
  ticket: string,
  comment: TicketComment | undefined,
  owner: string,
): RecordedOperation[] | undefined {
  const ops = trustedConsultation(home, ticket, comment, owner)?.operations;
  if (!ops?.length) return undefined;
  const shown = ops.flatMap((o): RecordedOperation[] => {
    if (
      typeof o.input !== 'string' ||
      typeof o.tool !== 'string' ||
      o.sha256 !== sha256Hex(o.input)
    )
      return [];
    try {
      return [
        {
          n: o.n,
          tool: o.tool,
          display: callDisplay(o.tool, o.input),
          length: o.input.length,
          sha256: o.sha256,
        },
      ];
    } catch {
      return [];
    }
  });
  return shown.length ? shown : undefined;
}

/**
 * いまの確認（コメント）に結びついた、止めた操作の記録。次のすべてを満たすときだけ返す:
 * 本人のコメントで確認の印がある、分身の本体が出した確認の記録（consultations）に同じコメントがある、
 * 止めた操作の記録が同じコメントのもので、確認の印の id と種類（reason）が合い、中身が筋の通ったもの。
 * 古い確認や、別の Mac で出した確認には無いので、許可は出さない
 */
export function trustedDenial(
  home: TwinHome,
  ticket: string,
  comment: TicketComment | undefined,
  owner: string,
): DenialRecord | undefined {
  if (!trustedConsultation(home, ticket, comment, owner) || !comment?.marker)
    return undefined;
  const attrs = comment.marker.attrs;
  const record = home
    .readJsonl<DenialRecord>(DENIALS_FILE)
    .findLast((r) => r.ticket === ticket && r.commentId === comment.id);
  if (
    !validDenial(record) ||
    record.escalationId !== attrs.id ||
    record.calls[0]!.kind !== attrs.reason
  )
    return undefined;
  return record;
}

/** 本人に見せる、入力の全文。Bash はコマンドそのまま（ほかの指定があれば、その下に全部）、ほかの道具は入力の JSON */
export function callDisplay(tool: string, inputJson: string): string {
  const input = JSON.parse(inputJson) as Record<string, unknown>;
  // 見えない文字・向きを変える文字は、\u{XXXX} にして見える形で出す（許可の対象は印字できる ASCII だけだが、表示でも隠さない）
  if (tool === 'Bash' && typeof input.command === 'string') {
    const { command, ...rest } = input;
    return escapeForDisplay(
      Object.keys(rest).length
        ? `${command}\n\n（このほかの指定）\n${JSON.stringify(rest, null, 2)}`
        : command,
    );
  }
  return escapeForDisplay(JSON.stringify(input, null, 2));
}

/** 画面に出す許可の中身。コアの記録から作り、コメントの文面からは作らない */
export function permitOfferFor(
  home: TwinHome,
  ticket: string,
  comment: TicketComment | undefined,
  owner: string,
): PermitOffer | undefined {
  const record = trustedDenial(home, ticket, comment, owner);
  if (!record) return undefined;
  return {
    commentId: record.commentId,
    option: record.permitOption,
    calls: record.calls.map((c): PermitCall => ({
      n: c.n,
      tool: c.tool,
      display: callDisplay(c.tool, c.input),
      length: c.input.length,
      sha256: c.sha256,
    })),
  };
}

// ---- 記録の整理 ----

/** 1 行ずつの記録を、keep が true の行だけ残して書き直す（一時ファイルに書いてから置き換える）。捨てた行数を返す */
function rewriteJsonl(
  home: TwinHome,
  name: string,
  keep: (record: Record<string, unknown>) => boolean,
): number {
  const file = home.file(name);
  if (!fs.existsSync(file)) return 0;
  const kept: string[] = [];
  let dropped = 0;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    let record: Record<string, unknown> | undefined;
    try {
      record = JSON.parse(line) as Record<string, unknown>;
    } catch {
      // 読めない行は、整理で消さない（原因を調べられるように残す）
    }
    if (record === undefined || keep(record)) kept.push(line);
    else dropped++;
  }
  if (!dropped) return 0;
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, kept.map((l) => `${l}\n`).join(''), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return dropped;
}

/**
 * 古い記録を捨てる。止めた操作の記録は、書いてから RECORD_RETENTION_DAYS 日を過ぎたもの。
 * 許可は、渡していない・使っていない分が残っている（outstanding）ものは、古くても捨てない。それ以外は、最後の事象から同じ日数を過ぎたら、事象ごと捨てる。
 * 同期で、読んでから置き換えるまでに別の追記が入らない（同じプロセスの中で完結する）
 */
export function pruneRecords(
  home: TwinHome,
  nowMs: number = Date.now(),
): { denials: number; grants: number } {
  const cutoff = nowMs - RECORD_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const old = (r: Record<string, unknown>) => {
    const t = typeof r.at === 'string' ? Date.parse(r.at) : NaN;
    return Number.isFinite(t) && t < cutoff;
  };
  const denials = rewriteJsonl(home, DENIALS_FILE, (r) => !old(r));
  const live = new Set(
    readGrants(home)
      .filter((g) => g.status === 'outstanding')
      .map((g) => g.id),
  );
  // 許可ごとに、最後の事象の時刻を調べる。1 つでも新しい事象があれば、その許可は残す
  const recent = new Set<string>();
  for (const e of home.readJsonl<GrantEvent>(GRANTS_FILE))
    if (!old(e)) recent.add(e.id);
  const grants = rewriteJsonl(
    home,
    GRANTS_FILE,
    (r) => live.has(r.id as string) || recent.has(r.id as string),
  );
  return { denials, grants };
}

// ---- 許可の記録（事象の追記） ----

export type EntryStatus = 'outstanding' | 'handed' | 'used' | 'expired';

export interface GrantEntry extends DeniedCall {
  status: EntryStatus;
}

export interface Grant {
  id: string;
  ticket: string;
  escalationId: string;
  commentId: number;
  stage: Stage;
  permitOption: number;
  createdAt: string;
  /** 本人の答え（アプリが書いた返信のコメント）の id。付くまで、許可は実行に渡らない */
  answerCommentId?: number;
  entries: GrantEntry[];
  /** 全部使った: used、まだ使える分がある: outstanding、そのほか: expired */
  status: 'outstanding' | 'used' | 'expired';
}

/** 追記先（テストで差し替える）。既定は、書いてから fsync する */
export interface GrantStore {
  append(name: string, record: unknown): void;
}

const defaultStore = (home: TwinHome): GrantStore => ({
  append(name, record) {
    const fd = fs.openSync(home.file(name), 'a', 0o600);
    try {
      fs.writeSync(fd, `${JSON.stringify(record)}\n`);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  },
});

interface GrantEvent {
  event: 'created' | 'armed' | 'handed' | 'used' | 'expired';
  id: string;
  n?: number;
  at: string;
  [k: string]: unknown;
}

/** 事象を畳んで、許可の今の状態にする */
export function readGrants(home: TwinHome): Grant[] {
  const grants = new Map<string, Grant>();
  for (const e of home.readJsonl<GrantEvent>(GRANTS_FILE)) {
    if (e.event === 'created') {
      const r = e as unknown as DenialRecord & { id: string; at: string };
      if (!validDenial(r) || grants.has(e.id)) continue;
      grants.set(e.id, {
        id: e.id,
        ticket: r.ticket,
        escalationId: r.escalationId,
        commentId: r.commentId,
        stage: r.stage,
        permitOption: r.permitOption,
        createdAt: e.at,
        entries: r.calls.map((c) => ({ ...c, status: 'outstanding' })),
        status: 'outstanding',
      });
      continue;
    }
    const g = grants.get(e.id);
    if (!g) continue;
    const entry = g.entries.find((x) => x.n === e.n);
    if (e.event === 'armed' && Number.isInteger(e.answerCommentId))
      g.answerCommentId ??= e.answerCommentId as number;
    else if (e.event === 'handed' && entry?.status === 'outstanding')
      entry.status = 'handed';
    else if (
      e.event === 'used' &&
      (entry?.status === 'handed' || entry?.status === 'outstanding')
    )
      entry.status = 'used';
    else if (
      e.event === 'expired' &&
      (entry?.status === 'handed' || entry?.status === 'outstanding')
    )
      entry.status = 'expired';
  }
  for (const g of grants.values())
    g.status = g.entries.some(
      (e) => e.status === 'outstanding' || e.status === 'handed',
    )
      ? 'outstanding'
      : g.entries.every((e) => e.status === 'used')
        ? 'used'
        : 'expired';
  return [...grants.values()];
}

const now = () => new Date().toISOString();

/** 本人が許可を答えたとき、止めた操作の記録から許可を作る（まだ実行には渡らない。armGrant で答えの印を付ける） */
export function createGrant(
  home: TwinHome,
  record: DenialRecord,
  store: GrantStore = defaultStore(home),
): Grant {
  const id = randomUUID();
  store.append(GRANTS_FILE, { ...record, event: 'created', id, at: now() });
  return readGrants(home).find((g) => g.id === id)!;
}

/** 本人の答え（返信のコメント）を書けたあとに、許可に答えの印を付ける */
export function armGrant(
  home: TwinHome,
  id: string,
  answerCommentId: number,
  store: GrantStore = defaultStore(home),
): void {
  store.append(GRANTS_FILE, { event: 'armed', id, answerCommentId, at: now() });
}

/** 許可の未使用の分を失効させる（理由を残す）。失効させた件数を返す。残せなかったものは数えない */
function expire(
  grants: Grant[],
  reason: string,
  store: GrantStore,
  notify?: (text: string) => void,
): number {
  let count = 0;
  for (const g of grants)
    for (const e of g.entries) {
      if (e.status !== 'outstanding' && e.status !== 'handed') continue;
      try {
        store.append(GRANTS_FILE, {
          event: 'expired',
          id: g.id,
          n: e.n,
          reason,
          at: now(),
        });
      } catch {
        continue;
      }
      e.status = 'expired';
      count++;
      try {
        notify?.(expiredText(e, reason));
      } catch {
        // 通知できなくても、残りの操作を失効させる
      }
    }
  return count;
}

const REASON_TEXT: Record<string, string> = {
  run_ended: '実行が終わったため',
  superseded: '新しい確認や答えに置き換わったため',
  not_current: '答えがいまの確認への、アプリの返答でなくなったため',
  other_stage: '別の段階の許可のため',
  not_armed: '答えの印が付いていないため',
  earlier_run_ended: '前の実行が終わらないまま止まったため',
  not_permittable: '許可できない種類のため',
  answer_failed: '返答を書けなかったため',
};
const expiredText = (e: DeniedCall, reason: string) =>
  `許可した操作 ${e.n}（${e.tool}）は使わずに失効しました（${REASON_TEXT[reason] ?? reason}）`;

/** チケットの未使用の許可を、すべて失効させる */
export function expireGrants(
  home: TwinHome,
  ticket: string,
  reason: string,
  notify?: (text: string) => void,
  store: GrantStore = defaultStore(home),
): number {
  return expire(
    readGrants(home).filter((g) => g.ticket === ticket),
    reason,
    store,
    notify,
  );
}

export interface GrantReport {
  n: number;
  tool: string;
  status: EntryStatus;
}

/**
 * 1 回のステージの実行に渡す許可。開くと、いまの確認への答えと確かめられた許可（isValid）だけを、実行に渡した印を残して受け取る
 * （残せないものは渡さない）。チケットの、それ以外の未使用の許可は失効させる。ガードは use で 1 回の呼び出しに使う。
 * finish で実行の終わりを迎え、使わなかった分を失効させる
 */
export class GrantSession implements GrantGate {
  private closed = false;
  private readonly usedBy = new Map<string, string>();

  private constructor(
    private readonly store: GrantStore,
    private readonly notify: (text: string) => void,
    readonly entries: (GrantEntry & { grant: string })[],
  ) {}

  static open(
    home: TwinHome,
    ticket: string,
    stage: Stage,
    isValid: (g: Grant) => boolean,
    notify: (text: string) => void,
    store: GrantStore = defaultStore(home),
  ): GrantSession {
    const entries: (GrantEntry & { grant: string })[] = [];
    try {
      pruneRecords(home);
    } catch (error) {
      notify(
        `古い許可の記録の整理に失敗しました（記録はそのまま残します）: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    for (const g of readGrants(home).filter((x) => x.ticket === ticket)) {
      if (g.status !== 'outstanding') continue;
      const fresh = g.entries.every((e) => e.status !== 'handed');
      const reason =
        g.stage !== stage
          ? 'other_stage'
          : !fresh
            ? 'earlier_run_ended'
            : g.answerCommentId === undefined
              ? 'not_armed'
              : !isValid(g)
                ? 'not_current'
                : undefined;
      if (reason) {
        expire([g], reason, store, notify);
        continue;
      }
      for (const e of g.entries) {
        if (e.status !== 'outstanding') continue;
        if (!isPermittable(e.kind)) {
          expire([{ ...g, entries: [e] }], 'not_permittable', store, notify);
          continue;
        }
        try {
          store.append(GRANTS_FILE, {
            event: 'handed',
            id: g.id,
            n: e.n,
            at: now(),
          });
        } catch {
          // 渡した印を残せないものは、渡さない（失効の記録も試みる）
          expire([{ ...g, entries: [e] }], 'run_ended', store);
          continue;
        }
        e.status = 'handed';
        entries.push({ ...e, grant: g.id });
      }
    }
    return new GrantSession(store, notify, entries);
  }

  use(req: {
    tool: string;
    input: Record<string, unknown>;
    kind: EscalationKind;
    toolUseId: string;
  }): boolean {
    if (this.closed) return false;
    // 呼び出しの id が無いものは、2 回目の確認（フックと canUseTool）と区別できないので、使わない（消費もしない）
    if (typeof req.toolUseId !== 'string' || req.toolUseId === '') return false;
    if (!isGrantableCall(req.tool, req.input)) return false;
    let json: string;
    try {
      json = canonicalJson(req.input);
    } catch {
      return false;
    }
    const key = `${req.tool}\n${json}`;
    const prior = this.usedBy.get(req.toolUseId);
    // フックと canUseTool が同じ呼び出しを 2 回確かめる。同じ内容なら、消費せずに通す
    if (prior !== undefined) return prior === key;
    const hash = sha256Hex(json);
    const entry = this.entries.find(
      (e) =>
        e.status === 'handed' &&
        e.kind === req.kind &&
        e.tool === req.tool &&
        e.sha256 === hash &&
        e.input === json,
    );
    if (!entry) return false;
    try {
      this.store.append(GRANTS_FILE, {
        event: 'used',
        id: entry.grant,
        n: entry.n,
        toolUseId: req.toolUseId,
        at: now(),
      });
    } catch {
      return false;
    }
    entry.status = 'used';
    this.usedBy.set(req.toolUseId, key);
    this.notify(
      `許可した操作 ${entry.n}（${entry.tool}）を使いました（入力の SHA-256: ${entry.sha256.slice(0, 12)}）`,
    );
    return true;
  }

  /** 実行の終わり。使わなかった許可を失効させ、操作ごとの結果を返す（ステージのコメントに書く） */
  finish(): GrantReport[] {
    this.closed = true;
    for (const e of this.entries) {
      if (e.status !== 'handed') continue;
      try {
        this.store.append(GRANTS_FILE, {
          event: 'expired',
          id: e.grant,
          n: e.n,
          reason: 'run_ended',
          at: now(),
        });
      } catch {
        // 残せなくても、この実行では使えない。次に開くときに、渡した印のまま残ったものとして失効する
      }
      e.status = 'expired';
      this.notify(expiredText(e, 'run_ended'));
    }
    return this.entries.map((e) => ({
      n: e.n,
      tool: e.tool,
      status: e.status,
    }));
  }
}

/** ステージのコメントに足す、プログラムが書く 1 ブロック（許可を渡した実行だけ） */
export function grantNote(report: GrantReport[]): string {
  if (!report.length) return '';
  const lines = report.map((r) =>
    r.status === 'used'
      ? `- 本人が許可した操作 ${r.n}（${r.tool}）: 使いました。許可どおりの呼び出しを 1 回だけ通しました（実行の結果は、上の報告のとおりです）`
      : `- 本人が許可した操作 ${r.n}（${r.tool}）: 使っていません。許可は、この実行の終わりで失効しました`,
  );
  return `\n\n（分身の本体が書いた記録）\n${lines.join('\n')}`;
}

/**
 * 許可した操作を使ったのに、ステージのコメントを書けない（リードが失敗・上限・中止で終わった）ときに、その記録だけを残すコメント。
 * 外部への送信などが起きたことを、Issue に残さないままにしない
 */
export function grantOnlyComment(stage: Stage, report: GrantReport[]): string {
  return `${marker('grant', { stage })}
### ${STAGE_LABEL[stage]}: 許可した操作の記録
${grantNote(report).trim()}${FOOTER}`;
}
