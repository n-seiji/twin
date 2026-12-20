import type { RepoRoutes } from '../shared/repo-routes';
import { STOPPED_OPERATIONS } from './autonomy';
import { DEFAULT_KINDS, kindName, type KindDef } from '../shared/definitions';
import { STAGE_LABEL, type Stage, type TicketKind } from '../shared/types';

// 「手順と任せ方」の手順の部分。repo ごとに、種類ごとの手順を段階の列に並べる。DOM には触らない純粋な関数だけを置く。

const ORDER = Object.keys(STAGE_LABEL) as Stage[];

export interface ProcedureCell {
  stage: Stage;
  /** この種類の手順にある段階。無い段階は通らない */
  stops: boolean;
  /** 手順の最初と最後の段階（そこから外には線を引かない） */
  first: boolean;
  last: boolean;
  /** 手順に無い段階で、手順の途中にあるので、線だけが通る（印は付けない。点線で描く） */
  through: boolean;
}

export interface ProcedureLine {
  kind: TicketKind;
  name: string;
  cells: ProcedureCell[];
}

export type RepoProcedure = { repo: string } & (
  | {
      lines: ProcedureLine[];
      /** 手順の決まりを守っていないので使わなかった上書きを、repo につき 1 行で */
      ignored?: string;
    }
  | { problem: string }
);

export interface Procedure {
  /** 読めた repo の手順の和を、段階の順に並べたもの。すべての行がこの列を共有する */
  stations: Stage[];
  repos: RepoProcedure[];
}

/** 種類の手順を、段階の列に置いた 1 行にする（手順の画面と、種類の編集が同じ線を描く） */
export function lineOf(
  kind: TicketKind,
  name: string,
  route: Stage[],
  stations: Stage[],
): ProcedureLine {
  const at = route.map((s) => stations.indexOf(s));
  const [firstAt, lastAt] = [Math.min(...at), Math.max(...at)];
  return {
    kind,
    name,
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

const ignoredLine = (
  ignored: NonNullable<RepoRoutes['ignoredRoutes']>,
  kinds: readonly KindDef[],
) =>
  `WORKFLOW.md の${ignored
    .map(
      (i) =>
        `「${kindName(kinds, i.kind)}」の手順は、決まりに合わないので使っていません（${i.reason}）`,
    )
    .join('。')}。そこは既定の手順で描いています`;

/** 読んだ手順を、設定の repo の順（repoRoutes が返す順）に行にする。読めなかった repo は、行の代わりに理由を持つ */
export function buildProcedure(
  loaded: readonly RepoRoutes[],
  kinds: readonly KindDef[] = DEFAULT_KINDS,
): Procedure {
  const readable = loaded.flatMap((r) => (r.routes ? [r.routes] : []));
  const stations = ORDER.filter((s) =>
    readable.some((routes) => kinds.some((k) => routes[k.id]?.includes(s))),
  );
  return {
    stations,
    repos: loaded.map((found): RepoProcedure => {
      const { repo, routes, ignoredRoutes } = found;
      if (!routes) return { repo, problem: unreadable(found.error) };
      return {
        repo,
        lines: kinds.flatMap((k) => {
          const route = routes[k.id];
          return route ? [lineOf(k.id, k.name, route, stations)] : [];
        }),
        ...(ignoredRoutes?.length
          ? { ignored: ignoredLine(ignoredRoutes, kinds) }
          : {}),
      };
    }),
  };
}

/** 止める操作を、repo ごとに。外した種類は、聞かないことが分かるように asks を偽にする */
export type RepoStopped = { repo: string } & (
  | { ops: { reason: string; label: string; asks: boolean }[] }
  | { problem: string }
);

export function buildStopped(loaded: readonly RepoRoutes[]): RepoStopped[] {
  return loaded.map(({ repo, escalationAlways, error }): RepoStopped => {
    if (!escalationAlways) return { repo, problem: unreadable(error) };
    return {
      repo,
      ops: STOPPED_OPERATIONS.map((o) => ({
        ...o,
        asks: escalationAlways.includes(o.reason),
      })),
    };
  });
}
