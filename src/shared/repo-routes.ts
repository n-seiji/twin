import type { Stage, TicketKind } from './types';

/** 設定の repo ひとつの、種類ごとの手順。WORKFLOW.md を読めたときだけ routes、読めなければ error（秘密は伏せた 1 行） */
export interface RepoRoutes {
  repo: string;
  routes?: Record<TicketKind, Stage[]>;
  error?: string;
}

// 手順の読み取りを renderer に渡す口（preload が出し、main が core に頼む）。まだ無い版でも画面は動くので、省けるものとして足す
declare module './types' {
  interface TwinApi {
    repoRoutes?(): Promise<RepoRoutes[]>;
  }
}
