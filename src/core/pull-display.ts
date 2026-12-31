import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { PullRequest } from '../shared/types';
import { augmentedPath } from './env';
import { pullQuery } from './pull-query.mjs';

// やり直しは切り替え先の REST に任せる。gh は部分的な応答でも非ゼロで終了する。
export async function queryPulls(
  env: NodeJS.ProcessEnv,
  repo: string,
  branch: string,
  timeoutMs = 5000,
): Promise<unknown> {
  const [owner, name] = repo.split('/');
  try {
    const { stdout } = await promisify(execFile)(
      'gh',
      [
        'api',
        'graphql',
        '-f',
        'query=' + pullQuery,
        '-f',
        'owner=' + owner,
        '-f',
        'name=' + name,
        '-f',
        'branch=' + branch,
      ],
      {
        env: { ...env, PATH: augmentedPath(env.PATH) },
        maxBuffer: 32 * 1024 * 1024,
        // 返らないまま止まっても、REST に切り替えて表示と送信を進める
        timeout: timeoutMs,
      },
    );
    return JSON.parse(stdout);
  } catch (e) {
    const { stdout, stderr } = e as { stdout?: string; stderr?: string };
    if (
      /rate limit|abuse detection|temporarily unavailable/i.test(stderr ?? '')
    )
      throw e;
    if (stdout) {
      const response = JSON.parse(stdout);
      if (response?.errors?.length) return response;
    }
    if (
      /Resource not accessible|insufficient scopes|requires .* scope|HTTP 403\b/i.test(
        stderr ?? '',
      )
    )
      return { errors: [{ type: 'FORBIDDEN' }] };
    throw e;
  }
}

export interface RawCheckRun {
  status: string;
  conclusion: string | null;
}

const FAILED_CONCLUSIONS = [
  'failure',
  'cancelled',
  'timed_out',
  'action_required',
  'startup_failure',
];

// 動かなかっただけのチェック（skipped、neutral）は、確かめた証拠にならない。draft の PR は CI が飛ばされがち
const NOT_EVIDENCE = ['skipped', 'neutral'];

export function checksOf(allRuns: RawCheckRun[]): PullRequest['checks'] {
  const runs = allRuns.filter(
    (r) =>
      !(r.status === 'completed' && NOT_EVIDENCE.includes(r.conclusion ?? '')),
  );
  if (!runs.length) return 'none';
  if (runs.some((r) => FAILED_CONCLUSIONS.includes(r.conclusion ?? '')))
    return 'failing';
  if (runs.some((r) => r.status !== 'completed' || r.conclusion === 'stale'))
    return 'pending';
  return 'passing';
}

/** check-runs と従来の commit status をあわせる。失敗が 1 つでもあれば failing、次に pending */
export function combineChecks(
  ...parts: PullRequest['checks'][]
): PullRequest['checks'] {
  for (const state of ['failing', 'pending', 'passing'] as const)
    if (parts.includes(state)) return state;
  return 'none';
}

// 欠けた応答を「PR がない」「通った」と扱わず、repo ごと REST に戻す。
function requireShape(ok: unknown): asserts ok {
  if (!ok) throw new Error('unexpected pull request response');
}
function object(value: unknown): Record<string, unknown> {
  requireShape(value && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}
function nodes(value: unknown) {
  const { nodes } = object(value);
  requireShape(Array.isArray(nodes));
  return nodes.map(object);
}
function more(value: unknown) {
  const flag = object(object(value).pageInfo).hasNextPage;
  requireShape(typeof flag === 'boolean');
  return flag;
}
function checksFor(pr: Record<string, unknown>): PullRequest['checks'] {
  const commits = nodes(pr.commits);
  requireShape(commits.length === 1);
  const { oid, statusCheckRollup } = object(commits[0].commit);
  requireShape(oid === pr.headRefOid);
  if (statusCheckRollup === null) return 'none';
  const { contexts, state } = object(statusCheckRollup);
  requireShape(typeof state === 'string');
  const runs: RawCheckRun[] = [];
  for (const c of nodes(contexts)) {
    if (c.__typename === 'CheckRun') {
      const { status, conclusion } = c;
      requireShape(
        typeof status === 'string' &&
          (typeof conclusion === 'string' || conclusion === null),
      );
      const result = conclusion?.toLowerCase() ?? null;
      requireShape(
        status !== 'COMPLETED' ||
          (result &&
            [
              'success',
              'stale',
              ...FAILED_CONCLUSIONS,
              ...NOT_EVIDENCE,
            ].includes(result)),
      );
      runs.push({ status: status.toLowerCase(), conclusion: result });
    } else {
      requireShape(
        c.__typename === 'StatusContext' &&
          typeof c.state === 'string' &&
          ['ERROR', 'FAILURE', 'SUCCESS', 'PENDING', 'EXPECTED'].includes(
            c.state,
          ),
      );
      const pending = c.state === 'PENDING' || c.state === 'EXPECTED';
      runs.push({
        status: pending ? 'pending' : 'completed',
        conclusion: pending
          ? null
          : c.state === 'SUCCESS'
            ? 'success'
            : 'failure',
      });
    }
  }
  return combineChecks(checksOf(runs), more(contexts) ? 'pending' : 'none');
}

export function displayPulls(
  raw: unknown,
  repo: string,
  branch: string,
  denied: Set<string>,
): PullRequest[] {
  const { data, errors } = object(raw);
  if (errors !== undefined) {
    requireShape(Array.isArray(errors));
    if (
      errors.some(
        (e) => e?.type === 'FORBIDDEN' && !/rate limit/i.test(e.message ?? ''),
      )
    )
      denied.add(repo);
    requireShape(!errors.length);
  }
  const pulls = object(object(data).repository).pullRequests;
  // 20 件を超えたら従来の一覧（最大 100 件）で並びも揃える。
  requireShape(!more(pulls));
  const result: PullRequest[] = [];
  for (const pr of nodes(pulls)) {
    const {
      headRepository,
      headRefName,
      headRefOid: head,
      number,
      title,
      url,
      state,
      isDraft,
      merged,
      body,
      additions,
      deletions,
      changedFiles,
      updatedAt,
    } = pr;
    if (headRepository === null) continue;
    const { nameWithOwner } = object(headRepository);
    requireShape(
      typeof headRefName === 'string' && typeof nameWithOwner === 'string',
    );
    if (headRefName !== branch || nameWithOwner !== repo) continue;
    requireShape(
      typeof head === 'string' &&
        head &&
        typeof number === 'number' &&
        typeof title === 'string' &&
        typeof url === 'string' &&
        typeof isDraft === 'boolean' &&
        typeof merged === 'boolean' &&
        (state === 'OPEN' || state === 'CLOSED' || state === 'MERGED') &&
        merged === (state === 'MERGED') &&
        typeof body === 'string' &&
        typeof additions === 'number' &&
        typeof deletions === 'number' &&
        typeof changedFiles === 'number' &&
        typeof updatedAt === 'string',
    );
    result.push({
      repo,
      number,
      head,
      title,
      url,
      state: merged
        ? 'merged'
        : state === 'CLOSED'
          ? 'closed'
          : isDraft
            ? 'draft'
            : 'open',
      body,
      additions,
      deletions,
      changedFiles,
      updatedAt,
      checks: checksFor(pr),
    });
  }
  return result;
}
