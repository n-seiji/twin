import type { Stage, TicketKind } from './types';

/** 設定の repo ひとつの、種類ごとの手順。WORKFLOW.md を読めたときだけ routes、読めなければ error（秘密は伏せた 1 行） */
export interface RepoRoutes {
  repo: string;
  routes?: Record<TicketKind, Stage[]>;
  error?: string;
}
