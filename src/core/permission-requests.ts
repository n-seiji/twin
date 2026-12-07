import type { Stage } from '../shared/types';
import { agentText, type BlockedItem } from './blocked-decision';
import {
  MAX_PERMIT_INPUT_CHARS,
  canonicalJson,
  readGrants,
  sha256Hex,
} from './grants';
import { judge, type BlockedOperation, type GuardContext } from './guard';
import type { TwinHome } from './home';
import type { AnswerRecord, ConsultationRecord } from './landing';

/**
 * 分身が、試す前に本人の許可を求めた操作（permission_requests。仕様書 9.3.1）。
 * 求められた操作は「起きた拒否」と同じに扱う: 本物のガードで判定し、本人の確認が要るもの（escalation 付きの拒否）だけが
 * 止めた操作と同じ形（BlockedOperation、requested: true）になって、既存の規則（許可の対象か、1 つの確認につき許可は 1 回、
 * 許可できないものが混ざれば許可なし）にそのまま従う。通る許可の道は増やさない。
 * 依頼の入力は {command} だけ（description や timeout は付けない）。許可は入力の全文が同じ呼び出しだけを通すので、
 * 本人が全文を見た呼び出しと分身が出す呼び出しが一致する。
 */

/** 1 つのステージの出力で読む依頼の件数 */
export const MAX_PERMISSION_REQUESTS = 3;
/** 依頼を理由にした相談を、1 つのチケットの 1 つのステージで出せる回数。超えたら今までの「本人の番」で止まる */
export const MAX_REQUESTED_CONSULTATIONS = 2;
/** 読む項目の上限。分身の出力は信頼できないので、長い配列を最後まで読まない */
const MAX_READ = 20;
/** 本人の答えが「この操作なしで続ける」かの見分け（選択肢の文面は、許可があるなしで「続ける」「続けさせる」） */
const WITHOUT_ANSWER = 'この操作なしで続け';

export interface PermissionRequest {
  command: string;
  purpose: string;
  without: string;
}

export interface ParsedRequests {
  requests: PermissionRequest[];
  /** 形が崩れていて読めなかった項目の数 */
  invalid: number;
  /** 上限（MAX_PERMISSION_REQUESTS）を超えたので読まなかった項目の数 */
  ignored: number;
}

/** ステージの出力の permission_requests を読む。外から来るデータなので、形を確かめ、文章は agentText で整える */
export function parsePermissionRequests(v: unknown): ParsedRequests {
  if (!Array.isArray(v)) return { requests: [], invalid: 0, ignored: 0 };
  const seen = new Set<string>();
  const valid: PermissionRequest[] = [];
  let invalid = 0;
  for (const raw of (v as unknown[]).slice(0, MAX_READ)) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const purpose = agentText(r.purpose);
    const without = agentText(r.without);
    if (
      typeof r.command !== 'string' ||
      !r.command.trim() ||
      r.command.length > MAX_PERMIT_INPUT_CHARS ||
      !purpose ||
      !without
    ) {
      invalid++;
      continue;
    }
    // 同じコマンドを 2 回頼んでも、許可は 1 件分
    if (seen.has(r.command)) continue;
    seen.add(r.command);
    valid.push({ command: r.command, purpose, without });
  }
  return {
    requests: valid.slice(0, MAX_PERMISSION_REQUESTS),
    invalid,
    ignored: Math.max(0, valid.length - MAX_PERMISSION_REQUESTS),
  };
}

/** 決まりで実行できない依頼（本人の確認が理由ではない拒否） */
export interface RefusedRequest extends PermissionRequest {
  reason: string;
}

export interface ClassifiedRequests {
  /** 本人に聞く依頼（止めた操作と同じ形。op.requested が true） */
  asks: BlockedItem[];
  refused: RefusedRequest[];
  /** 聞かずに決まった依頼について、次の実行で分身に伝える文（プログラムが書く） */
  settled: string[];
  /** ステージのコメントに足す、プログラムが書く 1 ブロック。何も無ければ空 */
  note: string;
}

type Earlier = ReadonlyMap<string, 'declined' | 'permitted'>;

const oneLine = (command: string) => agentText(command, 160);

/**
 * 依頼ごとに、本物のガードで判定する（ステージが動いたのと同じ文脈 ctx で）。
 * - 通る: 許可は要らない。聞かず、次の実行で分身に伝える
 * - 本人の確認が要る拒否: 止めた操作と同じ形にして聞く
 * - それ以外の拒否（履歴の書き換え、配送の拒否など）: 決まりで実行できない。許可は出さず、本人に伝える
 * 同じステージで、すでに依頼を理由にした相談に答えた同じコマンドは、聞き直さない（earlier）。
 * 実際に止められた操作（denied）と同じコマンドの依頼は、重ねない（同じ送信を 2 回通す許可にならないように）
 */
export function classifyRequests(
  parsed: ParsedRequests,
  o: { ctx: GuardContext; denied: BlockedOperation[]; earlier: Earlier },
): ClassifiedRequests {
  const deniedCommands = new Set(
    o.denied.map((d) => d.input?.command).filter((c) => typeof c === 'string'),
  );
  const asks: BlockedItem[] = [];
  const refused: RefusedRequest[] = [];
  const settled: string[] = [];
  const lines: string[] = [];
  for (const req of parsed.requests) {
    if (deniedCommands.has(req.command)) continue;
    const input = { command: req.command };
    const prior = o.earlier.get(sha256Hex(canonicalJson(input)));
    if (prior) {
      settled.push(
        prior === 'declined'
          ? `前の確認で、本人は断りました。同じコマンドを頼み直さず、この操作なしで続けてください: ${oneLine(req.command)}`
          : `前の確認で、本人は許可し、1 回分は済んでいます。同じコマンドをもう一度頼まないでください: ${oneLine(req.command)}`,
      );
      lines.push(
        `- 依頼「${oneLine(req.command)}」: 前の確認に本人が答えているので、聞き直していません`,
      );
      continue;
    }
    const { decision, copy, grantable } = judge('Bash', input, o.ctx);
    if (decision.behavior === 'allow') {
      settled.push(
        `このコマンドは、許可は要りません（ガードが通します）。確認を待たずに、そのまま実行してください: ${oneLine(req.command)}`,
      );
      lines.push(
        `- 依頼「${oneLine(req.command)}」: 許可は要らない操作なので、聞いていません`,
      );
      continue;
    }
    if (!decision.escalation || !copy) {
      const reason = decision.escalation
        ? '入力を記録できない形のため'
        : decision.reason;
      refused.push({ ...req, reason });
      lines.push(
        `- 依頼「${oneLine(req.command)}」: 決まりで実行できません（${reason}）`,
      );
      continue;
    }
    asks.push({
      op: {
        kind: decision.escalation,
        reason: decision.reason,
        // 本人に見せる全文（実行する操作の一部ではない。許可の根拠は input）
        command: `Bash ${req.command}`,
        tool: 'Bash',
        input: copy,
        grantable,
        requested: true,
      },
      report: {
        ref: 0,
        purpose: req.purpose,
        needed: true,
        without: req.without,
      },
    });
  }
  if (parsed.ignored)
    lines.push(
      `- 依頼が ${MAX_PERMISSION_REQUESTS} 件を超えたので、${parsed.ignored} 件は無視しました`,
    );
  if (parsed.invalid)
    lines.push(
      `- 形が崩れていて読めなかった依頼が ${parsed.invalid} 件あります`,
    );
  return {
    asks,
    refused,
    settled,
    note: lines.length
      ? `\n\n（分身の本体が書いた記録: 実行前の確認の依頼）\n${lines.join('\n')}`
      : '',
  };
}

const requestedRecords = (home: TwinHome, ticket: string, stage: Stage) =>
  home
    .readJsonl<ConsultationRecord>('state/consultations.jsonl')
    .filter(
      (r) => r.ticket === ticket && r.stage === stage && r.requested?.length,
    );

/** このステージで、依頼を理由にした相談を出した回数 */
export const requestedConsultations = (
  home: TwinHome,
  ticket: string,
  stage: Stage,
): number => requestedRecords(home, ticket, stage).length;

/**
 * このステージで、依頼を理由にした相談に本人が答えたコマンド（正規化した入力の SHA-256）と、その答え。
 * 答えは、コアの記録から決める（許可が作られていれば permitted、「この操作なしで続ける」と答えていれば declined）。
 * 方針を書いた答えは、どちらでもないので、聞き直せる（上限の範囲で）
 */
export function earlierRequests(
  home: TwinHome,
  ticket: string,
  stage: Stage,
): Map<string, 'declined' | 'permitted'> {
  const out = new Map<string, 'declined' | 'permitted'>();
  const grants = readGrants(home).filter((g) => g.ticket === ticket);
  const answers = home
    .readJsonl<AnswerRecord>('state/answers.jsonl')
    .filter((a) => a.ticket === ticket);
  for (const r of requestedRecords(home, ticket, stage)) {
    const answer = grants.some((g) => g.commentId === r.commentId)
      ? 'permitted'
      : answers.some(
            (a) =>
              a.consultationCommentId === r.commentId &&
              a.text?.includes(WITHOUT_ANSWER),
          )
        ? 'declined'
        : undefined;
    if (answer) for (const sha of r.requested ?? []) out.set(sha, answer);
  }
  return out;
}
