import { destinationHosts } from '../shared/blocked';
import { operationLine, type OperationSummary } from '../shared/operations';
import { canonicalJson, sha256Hex } from './grants';
import type { BlockedOperation } from './guard';
import { parseSelfContained } from './self-contained';

/**
 * 公開コメントと、ステージのコメントに書く操作の控え（shared/operations.ts）を、止めた操作・求められた操作から作る。
 * コマンドの文字は含めない。宛先は、説明の 1 文（describeOp）と同じ規則で決める
 */

const SAFE_TOOL = /[^A-Za-z0-9_.:-]/g;

export function summarizeOperation(
  op: BlockedOperation,
  n: number,
): OperationSummary {
  const tool = (op.tool ?? op.command.split(' ')[0] ?? '').replace(
    SAFE_TOOL,
    '?',
  );
  // 入力の記録が無い操作は、本人に見せる 1 行（op.command）から宛先を読む
  const cmd =
    op.tool === 'Bash'
      ? op.input?.command
      : op.tool === undefined && op.command.startsWith('Bash ')
        ? op.command.slice(5)
        : undefined;
  const parsed =
    typeof cmd === 'string' && op.grantable
      ? parseSelfContained(cmd)
      : undefined;
  const hosts =
    typeof cmd === 'string'
      ? destinationHosts(cmd, parsed?.ok ? parsed.url : undefined)
      : [];
  let input: string | undefined;
  try {
    input = op.input ? canonicalJson(op.input) : undefined;
  } catch {
    input = undefined;
  }
  return {
    n,
    tool: tool.slice(0, 100) || '?',
    hosts,
    ...(input !== undefined
      ? { length: input.length, sha256: sha256Hex(input) }
      : {}),
  };
}

/** 公開コメントの詳細の中身（操作ごとに 1 行） */
export const operationLines = (ops: BlockedOperation[]): string =>
  ops.map((op, i) => operationLine(summarizeOperation(op, i + 1))).join('\n');

/**
 * ステージのコメントなど、1 行に収めたい場所の短い言い方。コマンドの文字は含めない。SHA-256 は先頭 12 文字
 * （全部は詳細に書いてある）
 */
export function operationLabel(op: BlockedOperation): string {
  const s = summarizeOperation(op, 1);
  const parts = [
    s.tool,
    ...(s.hosts.length ? [`宛先 ${s.hosts.join('、')}`] : []),
    ...(s.length !== undefined && s.sha256
      ? [`入力 ${s.length} 文字`, `SHA-256 ${s.sha256.slice(0, 12)}…`]
      : []),
  ];
  return parts.join('、');
}

/**
 * アプリが全文を出すために、相談と一緒に core の記録（consultations.jsonl）へ残す入力。公開コメントには書かない。
 * 番号は、公開コメントの詳細の「操作 N」と同じ
 */
export function storedOperations(
  ops: BlockedOperation[],
): { n: number; tool: string; input: string; sha256: string }[] {
  return ops.flatMap((op, i) => {
    if (!op.input || typeof op.tool !== 'string') return [];
    try {
      const input = canonicalJson(op.input);
      return [{ n: i + 1, tool: op.tool, input, sha256: sha256Hex(input) }];
    } catch {
      return [];
    }
  });
}
