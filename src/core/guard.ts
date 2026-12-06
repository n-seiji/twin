import path from 'node:path';
import type { Autonomy } from '../shared/types';

/**
 * 分身の道具の使い方を決める（仕様書 8.2、9.3、18 章）。
 *
 * - ファイルの書き込みはワークスペースの中だけ
 * - `escalation.always` に当たる操作（main へのマージ、デプロイ、課金、データ削除、外部への送信）は止め、
 *   本人への確認（エスカレーション）に変える
 * - Issue への書き込みは分身の本体（runner）が行う。エージェントには書かせない（記録を一本化するため）
 *
 * 完璧な防御ではない（シェルは何でもできる）。よくある経路を止め、迷ったら止める側に倒す。
 */

export type EscalationKind = 'open_pr' | 'merge_to_base' | 'deploy' | 'payment' | 'data_deletion' | 'external_send';

export type GuardDecision =
  | { behavior: 'allow' }
  | { behavior: 'deny'; reason: string; escalation?: EscalationKind };

export interface GuardContext {
  workspace: string;
  baseBranch: string;
  /** 読み取りだけを許す（reviewer 用） */
  readOnly?: boolean;
  /** escalation.always。WORKFLOW.md で絞れる */
  escalateOn?: EscalationKind[];
  /** 任せ方。assist なら PR を出す前に、supervised（既定）ならマージの前に止める */
  autonomy?: Autonomy;
}

const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'WebSearch', 'WebFetch', 'TodoWrite', 'ToolSearch', 'NotebookRead']);
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

const ALL_ESCALATIONS: EscalationKind[] = ['open_pr', 'merge_to_base', 'deploy', 'payment', 'data_deletion', 'external_send'];

interface Rule {
  kind: EscalationKind | 'issue_write';
  test: (cmd: string, ctx: GuardContext) => boolean;
  reason: string;
}

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const RULES: Rule[] = [
  {
    kind: 'open_pr',
    reason: 'PR を出す前に本人の確認が必要です（任せ方: assist）',
    test: (cmd, ctx) => ctx.autonomy === 'assist' && (/\bgh\s+pr\s+create\b/.test(cmd) || /\bgh\s+api\b[^;&|]*\/pulls\b[^;&|]*-X\s*POST/i.test(cmd)),
  },
  {
    kind: 'merge_to_base',
    reason: 'ベースブランチへのマージ・push は本人の確認が必要です',
    test: (cmd, ctx) => {
      const base = esc(ctx.baseBranch);
      // dark ならマージ（gh pr merge）は任せる。直接の push と force push は止める
      const merge = ctx.autonomy !== 'dark' && (/\bgh\s+pr\s+merge\b/.test(cmd) || /\bgh\s+api\b.*\/merge\b/.test(cmd));
      return (
        merge ||
        new RegExp(`\\bgit\\s+push\\b[^;&|]*(?:\\s|:)(?:refs/heads/)?(?:${base}|main|master)(?:\\s|$|;|&|\\|)`).test(cmd) ||
        /\bgit\s+push\b[^;&|]*\s(?:--force\b|-f\b|--mirror\b|--delete\b)/.test(cmd)
      );
    },
  },
  {
    kind: 'deploy',
    reason: 'デプロイ・公開は本人の確認が必要です',
    test: (cmd) =>
      /\b(?:npm|pnpm|yarn|bun)\s+publish\b/.test(cmd) ||
      /\b(?:vercel|netlify)\b(?!\s+dev\b)/.test(cmd) ||
      /\b(?:fly|flyctl)\s+deploy\b/.test(cmd) ||
      /\bwrangler\s+(?:deploy|publish)\b/.test(cmd) ||
      /\bterraform\s+(?:apply|destroy)\b/.test(cmd) ||
      /\bkubectl\s+(?:apply|delete|rollout)\b/.test(cmd) ||
      /\bgh\s+release\s+create\b/.test(cmd) ||
      /\bdocker\s+push\b/.test(cmd),
  },
  {
    kind: 'payment',
    reason: '課金が発生する操作は本人の確認が必要です',
    test: (cmd) => /\bstripe\s+(?!listen\b|logs\b)\w+/.test(cmd) || /\b(?:purchase|checkout)\b.*--confirm/.test(cmd),
  },
  {
    kind: 'data_deletion',
    reason: 'データの削除は本人の確認が必要です',
    test: (cmd) =>
      /\bgh\s+(?:repo|issue|release)\s+delete\b/.test(cmd) ||
      /\bgh\s+api\b[^;&|]*-X\s*DELETE\b/i.test(cmd) ||
      /\b(?:DROP\s+(?:TABLE|DATABASE)|TRUNCATE\s+TABLE)\b/i.test(cmd) ||
      /\brm\s+(?:-[a-zA-Z]*\s+)*(?:\/|~|\$HOME)(?:\s|$|\/\s|\/\*)/.test(cmd),
  },
  {
    kind: 'external_send',
    reason: '外部への送信（メール、チャット、外部 API への書き込み）は本人の確認が必要です',
    test: (cmd) => {
      const sends = /\b(?:curl|wget|http|xh)\b/.test(cmd) && /(?:\s-X\s*(?:POST|PUT|PATCH|DELETE)\b|\s--data\b|\s-d\s|\s--form\b|\s-F\s|\s--json\b|--method=(?:POST|PUT|PATCH|DELETE))/i.test(cmd);
      const local = /\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])\b/.test(cmd);
      return (sends && !local) || /\b(?:sendmail|mail|mailx)\s/.test(cmd) || /\bslack\s+(?:chat|send)/.test(cmd);
    },
  },
  {
    kind: 'issue_write',
    reason: 'Issue への書き込みは分身の本体が行います。結果は最後の出力（JSON）に書いてください',
    test: (cmd) =>
      /\bgh\s+issue\s+(?:comment|edit|close|reopen|create|lock|transfer)\b/.test(cmd) ||
      /\bgh\s+api\b[^;&|]*\/issues\/\d+\/(?:comments|labels)\b/.test(cmd),
  },
];

/** 書き換えをしないコマンド（reviewer 用）。先頭のコマンドで判定する */
const READ_ONLY_COMMANDS =
  /^(?:git\s+(?:diff|log|show|status|branch|rev-parse|ls-files|blame)|ls|cat|head|tail|wc|grep|rg|find|tree|pwd|echo|(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?(?:test|lint|typecheck|check)\b|mise\s+run\s+(?:test|check|lint|typecheck)\b|node\s+--test|pytest|go\s+test|cargo\s+test)/;

function isInside(file: string, dir: string): boolean {
  const rel = path.relative(path.resolve(dir), path.resolve(dir, file));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function decide(toolName: string, input: Record<string, unknown>, ctx: GuardContext): GuardDecision {
  const escalateOn = new Set(ctx.escalateOn ?? ALL_ESCALATIONS);

  if (READ_TOOLS.has(toolName)) return { behavior: 'allow' };

  if (WRITE_TOOLS.has(toolName)) {
    if (ctx.readOnly) return { behavior: 'deny', reason: 'レビュアーはファイルを書き換えられません' };
    const file = String(input.file_path ?? input.notebook_path ?? '');
    if (!file || !isInside(file, ctx.workspace)) {
      return { behavior: 'deny', reason: `ワークスペース（${ctx.workspace}）の外には書き込めません` };
    }
    return { behavior: 'allow' };
  }

  if (toolName === 'Bash') {
    const cmd = String(input.command ?? '');
    for (const rule of RULES) {
      if (rule.kind !== 'issue_write' && rule.kind !== 'open_pr' && !escalateOn.has(rule.kind)) continue;
      if (rule.test(cmd, ctx)) {
        return rule.kind === 'issue_write'
          ? { behavior: 'deny', reason: rule.reason }
          : { behavior: 'deny', reason: rule.reason, escalation: rule.kind };
      }
    }
    if (ctx.readOnly) {
      const parts = cmd.split(/&&|\|\||;|\|/).map((p) => p.trim()).filter(Boolean);
      if (!parts.every((p) => READ_ONLY_COMMANDS.test(p))) {
        return { behavior: 'deny', reason: 'レビュアーは読み取りとテストのコマンドだけ使えます' };
      }
    }
    return { behavior: 'allow' };
  }

  if (ctx.readOnly && !toolName.startsWith('mcp__')) {
    return { behavior: 'deny', reason: `レビュアーは ${toolName} を使えません` };
  }
  return { behavior: 'allow' };
}
