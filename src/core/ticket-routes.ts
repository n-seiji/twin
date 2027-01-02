import { DEFAULT_KINDS, type KindDef } from '../shared/definitions';
import type { Ticket } from '../shared/types';
import { describeError } from './chat-routes';
import { routeFor, type Routes } from './domain';
import type { TwinHome } from './home';
import type { Tracker } from './tracker';
import { loadWorkflow } from './workflow';

/** 一覧と詳細を待たせる上限。ここまでに読めなければ、前に読めた手順（無ければ既定）で描く */
export const OVERLAY_TIMEOUT_MS = 3000;

/** WORKFLOW.md が無いときの sha の代わり */
const NO_FILE = '';

/**
 * sha は、読んだ WORKFLOW.md の blob sha（無ければ NO_FILE）。kinds は、その手順を読んだときの種類の定義。
 * 定義が変わったら、同じ sha でも読み直す
 */
type Known =
  | { sha: string; kinds: readonly KindDef[]; routes: Routes }
  | { sha: string; kinds: readonly KindDef[]; failed: string };

/** 手順はブランチごとに違う。ベースブランチの設定を変えたあとに、前のブランチの手順を使わない */
const branchKey = (repo: string, baseBranch: string) => `${repo}@${baseBranch}`;

/**
 * チケットの `route` を、そのリポジトリの WORKFLOW.md の手順にする。
 * 呼ぶたび（一覧は 60 秒ごと）にベースブランチの WORKFLOW.md を 1 回で読み（ブランチの先頭を引いてからファイルを読むと、一覧が 3 段になる）、
 * ファイルの blob sha が同じ手順は解釈し直さない。手順を変える適用も、GitHub で直接した編集も、blob sha が変わるので無効化の仕組みは要らない。
 * TTL にしなかったのは、外から編集した手順がしばらく古く描かれるため。
 *
 * この読み取りは一覧と詳細の表示を待たせるだけのもの。tracker の読み取りは一時的な失敗を最大 40 秒かけてやり直すので、
 * こちらは待つ時間に上限を置き、超えたら前の手順で描く（読みは裏で続け、読めたら次から使う）。
 * 同じ repo・ブランチの読みは同時に 1 つだけにして、遅い読みを 60 秒ごとに積まない
 */
export class TicketRoutes {
  /** repo とブランチごとに、最後に読んだ blob sha の結果。sha が変わったら置き換えるので、増え続けない */
  private readonly latest = new Map<string, Known>();
  /** repo とブランチごとに、最後に読めた手順（いまの sha が読めなかったときの代わり） */
  private readonly lastGood = new Map<string, Routes>();
  private readonly inflight = new Map<string, Promise<void>>();
  /** 毎回同じ失敗を記録し続けないよう、repo とブランチごとに最後の原因を覚える */
  private readonly lastError = new Map<string, string>();

  constructor(
    private readonly tracker: Pick<Tracker, 'getFileWithSha'>,
    private readonly home: Pick<TwinHome, 'appendJsonl'>,
    private readonly timeoutMs = OVERLAY_TIMEOUT_MS,
    private readonly kinds: () => readonly KindDef[] = () => DEFAULT_KINDS,
  ) {}

  /**
   * 種類が未判定のチケットも、実行（orchestrator）と同じく、その repo の機能の手順で描く。
   * 手順の読み取りは、チケットを読むのと同時に始める（repos は、tickets に出てくる repo のうち、読みたいもの）
   */
  async apply<T extends Pick<Ticket, 'repo' | 'kind' | 'route'>>(
    tickets: Promise<T[]>,
    repos: readonly string[],
    baseBranch: string,
  ): Promise<T[]> {
    const reading = new Map(
      repos.map((repo) => [repo, this.routesOf(repo, baseBranch)] as const),
    );
    const list = await tickets;
    const routes = new Map(
      await Promise.all(
        [...reading].map(async ([repo, r]) => [repo, await r] as const),
      ),
    );
    return list.map((t) => {
      const r = routes.get(t.repo);
      return r ? { ...t, route: routeFor(t.kind, r) } : t;
    });
  }

  private async routesOf(
    repo: string,
    baseBranch: string,
  ): Promise<Routes | undefined> {
    const key = branchKey(repo, baseBranch);
    const reading = this.inflight.get(key) ?? this.read(repo, baseBranch);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      reading,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, this.timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    const known = this.latest.get(key);
    return known && 'routes' in known ? known.routes : this.lastGood.get(key);
  }

  /** 読んで latest に残す。投げない（失敗は記録に残し、前の手順に任せる） */
  private read(repo: string, baseBranch: string): Promise<void> {
    const key = branchKey(repo, baseBranch);
    const reading = this.load(repo, baseBranch).finally(() =>
      this.inflight.delete(key),
    );
    this.inflight.set(key, reading);
    return reading;
  }

  private async load(repo: string, baseBranch: string): Promise<void> {
    const key = branchKey(repo, baseBranch);
    let sha: string | undefined;
    try {
      // ブランチ名が同名のタグと取り違えられないよう、完全な参照で読む
      const file = await this.tracker.getFileWithSha(
        repo,
        'WORKFLOW.md',
        `refs/heads/${baseBranch}`,
      );
      sha = file?.sha ?? NO_FILE;
      const kinds = this.kinds();
      const known = this.latest.get(key);
      if (known?.sha === sha && known.kinds === kinds) return;
      const workflow = await loadWorkflow(
        async () => file?.text,
        'WORKFLOW.md',
        kinds,
      );
      this.latest.set(key, { sha, kinds, routes: workflow.routes });
      this.lastGood.set(key, workflow.routes);
      this.lastError.delete(key);
    } catch (error) {
      const why = describeError(error);
      // 読めたのに解釈できなかった失敗は、その sha では変わらないので覚える。読めなかった失敗（通信など）は、次にやり直す
      if (sha !== undefined)
        this.latest.set(key, { sha, kinds: this.kinds(), failed: why });
      if (this.lastError.get(key) !== why) {
        this.lastError.set(key, why);
        this.log(`${repo}（${baseBranch}）`, why);
      }
    }
  }

  private log(from: string, why: string): void {
    const at = new Date().toISOString();
    try {
      this.home.appendJsonl(`logs/${at.slice(0, 10)}.jsonl`, {
        ticket: 'tickets',
        event: 'error',
        text: `${from} の手順を読めなかったので、前に読めた手順（無ければ既定の手順）で描きます: ${why}`,
        at,
      });
    } catch (error) {
      console.error('[twin] 手順の読み取りの失敗を記録できませんでした', error);
    }
  }
}
