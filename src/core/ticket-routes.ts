import { DEFAULT_KINDS, type KindDef } from '../shared/definitions';
import type { Ticket } from '../shared/types';
import { describeError } from './chat-routes';
import { routeFor, type Routes } from './domain';
import type { TwinHome } from './home';
import type { Tracker } from './tracker';
import { loadWorkflow } from './workflow';

/** 一覧と詳細を待たせる上限。ここまでに読めなければ、前に読めた手順（無ければ既定）で描く */
export const OVERLAY_TIMEOUT_MS = 3000;

/** kinds は、その手順を読んだときの種類の定義。定義が変わったら、同じ sha でも読み直す */
type Known =
  | { sha: string; kinds: readonly KindDef[]; routes: Routes }
  | { sha: string; kinds: readonly KindDef[]; failed: string };

/**
 * チケットの `route` を、そのリポジトリの WORKFLOW.md の手順にする。
 * 呼ぶたび（一覧は 60 秒ごと）にベースブランチの先頭 sha だけを読み、同じ sha の手順は読み直さない。
 * 手順を変える適用も、GitHub で直接した編集も、先頭 sha が変わるので無効化の仕組みは要らない。
 * TTL にしなかったのは、外から編集した手順がしばらく古く描かれるため。
 *
 * この読み取りは一覧と詳細の表示を待たせるだけのもの。tracker の読み取りは一時的な失敗を最大 40 秒かけてやり直すので、
 * こちらは待つ時間に上限を置き、超えたら前の手順で描く（読みは裏で続け、読めたら次から使う）。
 * 同じ repo の読みは同時に 1 つだけにして、遅い読みを 60 秒ごとに積まない
 */
export class TicketRoutes {
  /** repo ごとに、最後に読んだ先頭 sha の結果。sha が進んだら置き換えるので、増え続けない */
  private readonly latest = new Map<string, Known>();
  /** repo ごとに、最後に読めた手順（いまの sha が読めなかったときの代わり） */
  private readonly lastGood = new Map<string, Routes>();
  private readonly inflight = new Map<string, Promise<void>>();
  /** 毎回同じ失敗を記録し続けないよう、repo ごとに最後の原因を覚える */
  private readonly lastError = new Map<string, string>();

  constructor(
    private readonly tracker: Pick<Tracker, 'getBranchSha' | 'getFile'>,
    private readonly home: Pick<TwinHome, 'appendJsonl'>,
    private readonly timeoutMs = OVERLAY_TIMEOUT_MS,
    private readonly kinds: () => readonly KindDef[] = () => DEFAULT_KINDS,
  ) {}

  /** 種類が未判定のチケットも、実行（orchestrator）と同じく、その repo の機能の手順で描く */
  async apply<T extends Pick<Ticket, 'repo' | 'kind' | 'route'>>(
    tickets: T[],
    baseBranch: string,
  ): Promise<T[]> {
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
      return r ? { ...t, route: routeFor(t.kind, r) } : t;
    });
  }

  async applyOne<T extends Pick<Ticket, 'repo' | 'kind' | 'route'>>(
    ticket: T,
    baseBranch: string,
  ): Promise<T> {
    return (await this.apply([ticket], baseBranch))[0] as T;
  }

  private async routesOf(
    repo: string,
    baseBranch: string,
  ): Promise<Routes | undefined> {
    const reading = this.inflight.get(repo) ?? this.read(repo, baseBranch);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      reading,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, this.timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    const known = this.latest.get(repo);
    return known && 'routes' in known ? known.routes : this.lastGood.get(repo);
  }

  /** 読んで latest に残す。投げない（失敗は記録に残し、前の手順に任せる） */
  private read(repo: string, baseBranch: string): Promise<void> {
    const reading = this.load(repo, baseBranch).finally(() =>
      this.inflight.delete(repo),
    );
    this.inflight.set(repo, reading);
    return reading;
  }

  private async load(repo: string, baseBranch: string): Promise<void> {
    let sha: string | undefined;
    let fetched = false;
    try {
      sha = await this.tracker.getBranchSha(repo, baseBranch);
      const kinds = this.kinds();
      const known = this.latest.get(repo);
      if (known?.sha === sha && known.kinds === kinds) return;
      const at = sha;
      const workflow = await loadWorkflow(
        async () => {
          const text = await this.tracker.getFile(repo, 'WORKFLOW.md', at);
          fetched = true;
          return text;
        },
        'WORKFLOW.md',
        kinds,
      );
      this.latest.set(repo, { sha, kinds, routes: workflow.routes });
      this.lastGood.set(repo, workflow.routes);
      this.lastError.delete(repo);
    } catch (error) {
      const why = describeError(error);
      // 読めたのに解釈できなかった失敗は、その sha では変わらないので覚える。読めなかった失敗（通信など）は、次にやり直す
      if (fetched && sha)
        this.latest.set(repo, { sha, kinds: this.kinds(), failed: why });
      if (this.lastError.get(repo) !== why) {
        this.lastError.set(repo, why);
        this.log(repo, why);
      }
    }
  }

  private log(repo: string, why: string): void {
    const at = new Date().toISOString();
    try {
      this.home.appendJsonl(`logs/${at.slice(0, 10)}.jsonl`, {
        ticket: 'tickets',
        event: 'error',
        text: `${repo} の手順を読めなかったので、前に読めた手順（無ければ既定の手順）で描きます: ${why}`,
        at,
      });
    } catch (error) {
      console.error('[twin] 手順の読み取りの失敗を記録できませんでした', error);
    }
  }
}
