import { Liquid } from 'liquidjs';
import YAML from 'yaml';
import { DEFAULT_KINDS, type KindDef } from '../shared/definitions';
import type { Stage, TicketKind } from '../shared/types';
import {
  DEFAULT_ROUTES,
  routesOf,
  validateRoute,
  withDone,
  type Routes,
} from './domain';
import type { EscalationKind } from './guard';
import type { Tracker } from './tracker';

/**
 * WORKFLOW.md（仕様書 5.3、Symphony 準拠）。YAML の設定と、リポジトリ固有の指示（Liquid テンプレート）から成る。
 * リポジトリに無ければ既定のものを使う。未知のキーは無視し、テンプレートの未知の変数はエラーにする。
 */

export interface IgnoredRoute {
  kind: TicketKind;
  reason: string;
}

export interface Workflow {
  hooks: { after_create?: string; before_run?: string };
  agent: { max_turns?: number };
  claude: { allowed_tools?: string[] };
  review: { max_rounds: number };
  escalation: { always: EscalationKind[] };
  preview?: { command: string; ready_path: string };
  feedback: { enabled: boolean };
  /** マージの判断（仕様書 7.7）。人が見る条件の下限と、マージの前に動かす確認コマンド */
  merge: {
    max_lines: number;
    max_files: number;
    /** これに当たるパスを変えたら、人が見る。glob（`**`、`*`） */
    sensitive_paths: string[];
    verify?: string;
  };
  /** 種類ごとの手順。WORKFLOW.md の routes で上書きできる */
  routes: Routes;
  /** 読み込み時の警告（無視した routes など） */
  warnings: string[];
  /** 決まりを守っていないので無視した routes の上書き（画面が言い直せるよう、警告とは別に持つ） */
  ignoredRoutes: IgnoredRoute[];
  /** リポジトリ固有の指示（テンプレート） */
  template: string;
  /** どこから読んだか */
  source: string;
}

const ESCALATIONS: EscalationKind[] = [
  'open_pr',
  'merge_to_base',
  'deploy',
  'payment',
  'data_deletion',
  'external_send',
];

export const DEFAULT_SENSITIVE_PATHS = [
  'src/core/guard.ts',
  'src/core/landing.ts',
  'src/core/orchestrator.ts',
  'src/core/prompts.ts',
  'src/core/workflow.ts',
  'src/core/agent.ts',
  'src/core/tracker.ts',
  'src/core/workspace-checks.ts',
  'src/core/workspace.ts',
  'src/core/env.ts',
  'src/core/home.ts',
  'src/core/service.ts',
  'src/core/redact.ts',
  'src/main.ts',
  'src/main/**',
  'src/preload.ts',
  'CLAUDE.md',
  'AGENTS.md',
  '**/.claude/**',
  '.mcp.json',
  '.gitmodules',
  '.gitattributes',
  'WORKFLOW.md',
  'mise.toml',
  '.mise.toml',
  '**/mise.toml',
  'tsconfig*.json',
  'vitest.config.*',
  'vite*.config.*',
  'forge.config.*',
  'package.json',
  '**/package.json',
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lock*',
  '**/*.lock',
  'pnpm-workspace.yaml',
  '.npmrc',
  '.env*',
  '**/.env*',
  '.github/**',
  '.husky/**',
  'lefthook.yml',
  '**/*secret*',
  '**/migrations/**',
];

const DEFAULT_MERGE: Workflow['merge'] = {
  max_lines: 200,
  max_files: 10,
  sensitive_paths: DEFAULT_SENSITIVE_PATHS,
};

export const DEFAULT_WORKFLOW: Workflow = {
  hooks: {},
  agent: {},
  claude: {},
  review: { max_rounds: 3 },
  escalation: { always: ESCALATIONS },
  feedback: { enabled: true },
  merge: DEFAULT_MERGE,
  routes: DEFAULT_ROUTES,
  warnings: [],
  ignoredRoutes: [],
  template: '',
  source: '（既定）',
};

/** routes の上書き（キーは definitions.yaml の種類の id）。決まりを守らない手順は無視して既定のままにし、警告を返す */
function parseRoutes(
  raw: unknown,
  kinds: readonly KindDef[],
): {
  routes: Routes;
  warnings: string[];
  ignored: IgnoredRoute[];
} {
  const routes: Routes = routesOf(kinds);
  const warnings: string[] = [];
  const ignored: IgnoredRoute[] = [];
  const given = (raw ?? {}) as Record<string, unknown>;
  for (const { id: kind, changes } of kinds) {
    const asked = Object.hasOwn(given, kind) ? given[kind] : undefined;
    if (!Array.isArray(asked)) continue;
    const route = withDone((asked as unknown[]).map(String) as Stage[]);
    try {
      validateRoute(route);
      if (changes === 'none' && route.includes('implementation'))
        throw new Error(
          '変更を作らない種類（changes: none）に implementation は入れられません',
        );
      routes[kind] = route;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      warnings.push(`WORKFLOW.md の routes.${kind} を無視します: ${reason}`);
      ignored.push({ kind, reason });
    }
  }
  return { routes, warnings, ignored };
}

/** .nan や .inf、0、負の数は、上限として意味が無い（NaN との比較は常に偽で、下限をすり抜ける） */
const positive = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;

/** front matter と本文に分ける形。parseWorkflow と、routes だけを書き換える workflow-edit.ts で同じものを使う */
export const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export function parseWorkflow(
  text: string,
  source: string,
  kinds: readonly KindDef[] = DEFAULT_KINDS,
): Workflow {
  // BOM があると先頭が --- に合わず、front matter がまるごと黙って無視される
  const m = FRONT_MATTER.exec(text.replace(/^\uFEFF/, ''));
  const front = (m ? YAML.parse(m[1] ?? '') : {}) as Record<string, any> | null;
  const body = m ? (m[2] ?? '') : text;
  const f = front ?? {};
  const always = Array.isArray(f.escalation?.always)
    ? (f.escalation.always as unknown[])
        .map(String)
        .filter((k): k is EscalationKind =>
          (ESCALATIONS as string[]).includes(k),
        )
    : ESCALATIONS;
  const preview =
    typeof f.preview?.command === 'string'
      ? {
          command: f.preview.command as string,
          ready_path:
            typeof f.preview.ready_path === 'string'
              ? f.preview.ready_path
              : '/',
        }
      : undefined;
  const { routes, warnings, ignored } = parseRoutes(f.routes, kinds);
  return {
    hooks: {
      after_create:
        typeof f.hooks?.after_create === 'string'
          ? f.hooks.after_create
          : undefined,
      before_run:
        typeof f.hooks?.before_run === 'string'
          ? f.hooks.before_run
          : undefined,
    },
    agent: {
      max_turns:
        typeof f.agent?.max_turns === 'number' ? f.agent.max_turns : undefined,
    },
    claude: {
      allowed_tools: Array.isArray(f.claude?.allowed_tools)
        ? f.claude.allowed_tools.map(String)
        : undefined,
    },
    review: {
      max_rounds:
        typeof f.review?.max_rounds === 'number' ? f.review.max_rounds : 3,
    },
    escalation: { always },
    preview,
    feedback: { enabled: f.feedback?.enabled !== false },
    merge: {
      max_lines: positive(f.merge?.max_lines, DEFAULT_MERGE.max_lines),
      max_files: positive(f.merge?.max_files, DEFAULT_MERGE.max_files),
      // 足すだけ。リポジトリ側（実装役が変えられる場所ではないが）の設定で、既定の守りを外せないようにする
      sensitive_paths: [
        ...new Set([
          ...DEFAULT_SENSITIVE_PATHS,
          ...(Array.isArray(f.merge?.sensitive_paths)
            ? f.merge.sensitive_paths.map(String)
            : []),
        ]),
      ],
      verify:
        typeof f.merge?.verify === 'string' && f.merge.verify.trim()
          ? f.merge.verify
          : undefined,
    },
    routes,
    warnings,
    ignoredRoutes: ignored,
    template: body.trim(),
    source,
  };
}

/**
 * WORKFLOW.md の中身を読んで返す関数。無ければ undefined。
 * 作業用のコピーのファイルも、そこの git の参照（origin/<base>）も、エージェントが書き換えられる。
 * hooks（本人の権限で動く）と merge の設定を握られないよう、GitHub のベースブランチの先頭から読む
 */
export type WorkflowReader = () => Promise<string | undefined>;

export function githubWorkflowReader(
  tracker: Pick<Tracker, 'getBranchSha' | 'getFile'>,
  repo: string,
  baseBranch: string,
): WorkflowReader {
  return async () =>
    tracker.getFile(
      repo,
      'WORKFLOW.md',
      await tracker.getBranchSha(repo, baseBranch),
    );
}

/** WORKFLOW.md を読む。無ければ既定 */
export async function loadWorkflow(
  read: WorkflowReader,
  source = 'WORKFLOW.md',
  kinds: readonly KindDef[] = DEFAULT_KINDS,
): Promise<Workflow> {
  const text = await read();
  if (text === undefined)
    return kinds === DEFAULT_KINDS
      ? DEFAULT_WORKFLOW
      : { ...DEFAULT_WORKFLOW, routes: routesOf(kinds) };
  return parseWorkflow(text, source, kinds);
}

const liquid = new Liquid({ strictVariables: true, strictFilters: true });

export async function renderTemplate(
  template: string,
  vars: Record<string, unknown>,
): Promise<string> {
  if (!template) return '';
  return liquid.parseAndRender(template, vars);
}
