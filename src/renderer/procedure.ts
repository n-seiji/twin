import type { RepoRoutes } from '../shared/repo-routes';
import {
  KIND_NAME,
  STAGE_LABEL,
  TICKET_KINDS,
  type Stage,
  type TicketKind,
} from '../shared/types';

// 「手順と任せ方」の手順の部分。repo ごとに、種類ごとの手順を駅の列に並べる。DOM には触らない純粋な関数だけを置く。

const ORDER = Object.keys(STAGE_LABEL) as Stage[];

export interface ProcedureCell {
  stage: Stage;
  /** この種類の手順にある駅。無い駅は通らない */
  stops: boolean;
  /** 止まる最初と最後の駅（そこから外には線を引かない） */
  first: boolean;
  last: boolean;
  /** 止まらない駅で、手順の途中にあるので線だけ通る */
  through: boolean;
}

export interface ProcedureLine {
  kind: TicketKind;
  name: string;
  cells: ProcedureCell[];
}

export type RepoProcedure = { repo: string } & (
  | { lines: ProcedureLine[] }
  | { problem: string }
);

export interface Procedure {
  /** 読めた repo の手順の和を、段階の順に並べたもの。すべての行がこの列を共有する */
  stations: Stage[];
  repos: RepoProcedure[];
}

function lineOf(
  kind: TicketKind,
  route: Stage[],
  stations: Stage[],
): ProcedureLine {
  const at = route.map((s) => stations.indexOf(s));
  const [firstAt, lastAt] = [Math.min(...at), Math.max(...at)];
  return {
    kind,
    name: KIND_NAME[kind],
    cells: stations.map((stage, i) => {
      const stops = route.includes(stage);
      return {
        stage,
        stops,
        first: stops && i === firstAt,
        last: stops && i === lastAt,
        through: !stops && i > firstAt && i < lastAt,
      };
    }),
  };
}

export const unreadable = (error: string | undefined): string =>
  `WORKFLOW.md を読めなかったので、手順を出せません${error ? `: ${error}` : ''}`;

/** 設定の repo の順に、読んだ手順を行にする。読めなかった repo と、結果に無い repo は、行の代わりに理由を持つ */
export function buildProcedure(
  repos: readonly string[],
  loaded: readonly RepoRoutes[],
): Procedure {
  const byRepo = new Map(loaded.map((r) => [r.repo, r]));
  const readable = repos.flatMap((repo) => {
    const routes = byRepo.get(repo)?.routes;
    return routes ? [routes] : [];
  });
  const stations = ORDER.filter((s) =>
    readable.some((routes) => TICKET_KINDS.some((k) => routes[k].includes(s))),
  );
  return {
    stations,
    repos: repos.map((repo): RepoProcedure => {
      const found = byRepo.get(repo);
      if (!found?.routes) return { repo, problem: unreadable(found?.error) };
      const { routes } = found;
      return {
        repo,
        lines: TICKET_KINDS.map((k) => lineOf(k, routes[k], stations)),
      };
    }),
  };
}
