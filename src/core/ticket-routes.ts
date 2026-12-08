import type { Ticket } from '../shared/types';
import { describeError } from './chat-routes';
import { DEFAULT_ROUTES, routeFor, type Routes } from './domain';
import type { Tracker } from './tracker';
import { parseWorkflow } from './workflow';

/**
 * チケットの `route` を、そのリポジトリの WORKFLOW.md の手順にする。
 * 一覧を作るたび（60 秒ごと）にベースブランチの先頭 sha だけを読み、同じ sha の手順は読み直さない。
 * 手順を変える適用も、GitHub で直接した編集も、先頭 sha が変わるので無効化の仕組みは要らない。
 * TTL にしなかったのは、外から編集した手順がしばらく古く描かれるため
 */
export class TicketRoutes {
  private readonly bySha = new Map<string, Routes>();
  /** 60 秒ごとに同じ失敗を記録し続けないよう、repo ごとに最後の原因を覚える */
  private readonly lastError = new Map<string, string>();

  constructor(
    private readonly tracker: Pick<Tracker, 'getBranchSha' | 'getFile'>,
    private readonly onError: (repo: string, why: string) => void,
  ) {}

  /** 読めない repo は、既定の手順のまま返す（一覧を失敗させない）。種類が未判定のチケットは触らない */
  async apply(tickets: Ticket[], baseBranch: string): Promise<Ticket[]> {
    const repos = [...new Set(tickets.map((t) => t.repo))];
    const routes = new Map(
      await Promise.all(
        repos.map(
          async (repo) =>
            [repo, await this.routesOf(repo, baseBranch)] as const,
        ),
      ),
    );
    return tickets.map((t) => {
      const r = routes.get(t.repo);
      return r && t.kind ? { ...t, route: routeFor(t.kind, r) } : t;
    });
  }

  private async routesOf(
    repo: string,
    baseBranch: string,
  ): Promise<Routes | undefined> {
    try {
      const sha = await this.tracker.getBranchSha(repo, baseBranch);
      const key = `${repo}@${sha}`;
      const known = this.bySha.get(key);
      if (known) return known;
      const text = await this.tracker.getFile(repo, 'WORKFLOW.md', sha);
      const routes =
        text === undefined
          ? DEFAULT_ROUTES
          : parseWorkflow(text, 'WORKFLOW.md').routes;
      this.bySha.set(key, routes);
      this.lastError.delete(repo);
      return routes;
    } catch (error) {
      const why = describeError(error);
      if (this.lastError.get(repo) !== why) {
        this.lastError.set(repo, why);
        this.onError(repo, why);
      }
      return undefined;
    }
  }
}
