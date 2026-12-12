import type { PermissionReason } from './ask-group';
import type { Stage, TicketKind } from './types';

/**
 * 設定の repo ひとつの、WORKFLOW.md の読み結果。読めたときだけ routes と escalationAlways、読めなければ error（秘密は伏せた 1 行）。
 * 実行（orchestrator）が読むのと同じ読み方で読んだもの
 */
export interface RepoRoutes {
  repo: string;
  routes?: Record<TicketKind, Stage[]>;
  /** WORKFLOW.md の escalation.always。ガードが止めて本人に聞く種類（外した種類は聞かない） */
  escalationAlways?: PermissionReason[];
  /** 手順の決まりを守っていないので使わず、既定のままにした上書き */
  ignoredRoutes?: { kind: TicketKind; reason: string }[];
  error?: string;
}
