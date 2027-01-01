/**
 * アプリが呼ぶ `gh` の代わり。TWIN_VERIFY_DIR の github.json だけを読み書きし、通信はしない。
 * 呼ばれた内容は gh-calls.jsonl に残す。知らない呼び出しは、本物の gh には渡さず 404 で断る。
 */
import { pullQuery } from '../../../../src/core/pull-query.mjs';
import fs from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';

const dir = process.env.TWIN_VERIFY_DIR;
if (!dir) throw new Error('TWIN_VERIFY_DIR がありません');
const STATE = path.join(dir, 'github.json');
const LOCK = path.join(dir, 'github.lock');
const args = process.argv.slice(2);

const fail = (text) => {
  process.stderr.write(`${text}\n`);
  process.exit(1);
};

if (args[0] === '--version') {
  console.log('gh version 0.0.0-verify (fake)');
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'token') {
  console.log('verify-not-a-token');
  process.exit(0);
}
if (args[0] !== 'api') {
  fs.appendFileSync(
    path.join(dir, 'gh-calls.jsonl'),
    `${JSON.stringify({ at: new Date().toISOString(), method: 'gh', path: args.join(' '), status: 404 })}\n`,
  );
  fail(`verify: gh ${args[0]} は使えません`);
}

const graphql = args[1] === 'graphql';
const method = graphql ? 'GRAPHQL' : args[args.indexOf('-X') + 1];
const endpoint = graphql ? 'graphql' : args[3];
const url = new URL(endpoint, 'https://verify.invalid/');
const route = url.pathname.slice(1);
const body = args.includes('--input')
  ? JSON.parse(fs.readFileSync(0, 'utf8'))
  : undefined;

function locked(fn) {
  const until = Date.now() + 5000;
  for (;;) {
    try {
      fs.mkdirSync(LOCK);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST' || Date.now() > until) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmdirSync(LOCK);
  }
}

const NOT_FOUND = Symbol('404');
const touched = (issue, change) => ({
  ...issue,
  ...change,
  updated_at: new Date().toISOString(),
});
const named = (labels) =>
  labels.map((l) => (typeof l === 'string' ? { name: l } : l));

/** 応答と、変わったあとの状態（変わらなければ省く） */
function handle(s) {
  if (graphql) {
    const [owner, name] = s.repo.split('/');
    const prefix = [
      'api',
      'graphql',
      '-f',
      'query=' + pullQuery,
      '-f',
      'owner=' + owner,
      '-f',
      'name=' + name,
      '-f',
    ];
    if (
      args.length !== prefix.length + 1 ||
      prefix.some((v, i) => args[i] !== v) ||
      !args.at(-1).startsWith('branch=')
    )
      return { out: NOT_FOUND };
    const branch = args.at(-1).slice(7);
    const own = s.pulls.filter((p) => p.head.ref === branch);
    const nodes = own.slice(0, 20).map((p) => ({
      number: p.number,
      title: p.title,
      url: p.html_url,
      state: p.merged ? 'MERGED' : p.state.toUpperCase(),
      isDraft: p.draft,
      merged: p.merged,
      body: p.body ?? '',
      additions: p.additions,
      deletions: p.deletions,
      changedFiles: p.changed_files,
      updatedAt: p.updated_at,
      headRefName: p.head.ref,
      headRefOid: p.head.sha,
      headRepository: p.head.repo
        ? { nameWithOwner: p.head.repo.full_name }
        : null,
      commits: {
        nodes: [
          {
            commit: {
              oid: p.head.sha,
              statusCheckRollup: {
                state: 'SUCCESS',
                contexts: {
                  pageInfo: { hasNextPage: false },
                  nodes: [
                    {
                      __typename: 'CheckRun',
                      name: 'check',
                      status: 'COMPLETED',
                      conclusion: 'SUCCESS',
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    }));
    return {
      out: {
        data: {
          repository: {
            pullRequests: { pageInfo: { hasNextPage: own.length > 20 }, nodes },
          },
        },
      },
    };
  }
  if (route === 'user') return { out: { login: s.viewer } };
  const prefix = `repos/${s.repo}/`;
  if (!route.startsWith(prefix)) return { out: NOT_FOUND };
  const parts = route.slice(prefix.length).split('/');
  const [kind, key, sub] = parts;
  const list = (items) =>
    Number(url.searchParams.get('page') ?? 1) > 1 ? [] : items;
  const number = Number(key);
  const issue = s.issues.find((i) => i.number === number);
  const replace = (next) => ({
    ...s,
    issues: s.issues.map((i) => (i.number === next.number ? next : i)),
  });

  if (kind === 'labels' && method === 'GET') return { out: list(s.labels) };
  if (kind === 'labels' && method === 'POST')
    return { out: body, next: { ...s, labels: [...s.labels, body] } };

  if (kind === 'issues' && !key && method === 'GET') {
    const state = url.searchParams.get('state') ?? 'open';
    const label = url.searchParams.get('labels');
    return {
      out: list(
        s.issues.filter(
          (i) =>
            i.state === state &&
            (!label || i.labels.some((l) => l.name === label)),
        ),
      ),
    };
  }
  if (kind === 'issues' && !key && method === 'POST') {
    const created = touched(
      {
        number: s.nextNumber,
        title: body.title,
        body: body.body ?? '',
        html_url: `https://github.com/${s.repo}/issues/${s.nextNumber}`,
        state: 'open',
        state_reason: null,
        closed_at: null,
        user: { login: s.viewer },
        labels: named(body.labels ?? []),
      },
      {},
    );
    return {
      out: created,
      next: {
        ...s,
        nextNumber: s.nextNumber + 1,
        issues: [...s.issues, created],
      },
    };
  }
  if (kind === 'issues' && issue) {
    if (sub === 'comments' && method === 'GET')
      return { out: list(s.comments[number] ?? []) };
    if (sub === 'comments' && method === 'POST') {
      const created = {
        id: s.nextId,
        body: body.body,
        html_url: `${issue.html_url}#issuecomment-${s.nextId}`,
        created_at: new Date().toISOString(),
        user: { login: s.viewer, type: 'User' },
        reactions: { '+1': 0, '-1': 0 },
      };
      return {
        out: created,
        next: {
          ...replace(touched(issue, {})),
          nextId: s.nextId + 1,
          comments: {
            ...s.comments,
            [number]: [...(s.comments[number] ?? []), created],
          },
        },
      };
    }
    if (sub === 'labels' && method === 'DELETE' && parts[3]) {
      const name = decodeURIComponent(parts[3]);
      const labels = issue.labels.filter((l) => l.name !== name);
      if (labels.length === issue.labels.length) return { out: NOT_FOUND };
      return { out: labels, next: replace(touched(issue, { labels })) };
    }
    if (sub === 'labels' && (method === 'POST' || method === 'PUT')) {
      const given = named(body.labels);
      const labels =
        method === 'PUT'
          ? given
          : [
              ...issue.labels,
              ...given.filter(
                (l) => !issue.labels.some((x) => x.name === l.name),
              ),
            ];
      return { out: labels, next: replace(touched(issue, { labels })) };
    }
    if (!sub && method === 'GET') return { out: issue };
    if (!sub && method === 'PATCH') {
      const next = touched(issue, {
        ...body,
        ...(body.state === 'closed'
          ? { closed_at: new Date().toISOString() }
          : {}),
      });
      return { out: next, next: replace(next) };
    }
  }

  if (kind === 'pulls' && method === 'GET') {
    if (!key) {
      const head = url.searchParams.get('head')?.split(':')[1];
      return { out: list(s.pulls.filter((p) => !head || p.head.ref === head)) };
    }
    const pr = s.pulls.find((p) => p.number === number);
    if (pr && !sub) return { out: pr };
    if (pr && sub === 'files')
      return { out: list([{ filename: 'README.md', status: 'modified' }]) };
  }
  if (kind === 'branches' && key === 'main')
    return { out: { name: 'main', commit: { sha: 'a'.repeat(40) } } };
  if (kind === 'commits' && sub === 'check-runs')
    return {
      out: {
        total_count: 1,
        check_runs: [
          { name: 'check', status: 'completed', conclusion: 'success' },
        ],
      },
    };
  if (kind === 'commits' && sub === 'status')
    return { out: { state: 'pending', statuses: [] } };
  return { out: NOT_FOUND };
}

const ms = Number(process.env.TWIN_VERIFY_GH_DELAY_MS ?? 0);
if (ms > 0) await delay(ms);
const out = locked(() => {
  const result = handle(JSON.parse(fs.readFileSync(STATE, 'utf8')));
  if (result.next)
    fs.writeFileSync(STATE, JSON.stringify(result.next, null, 2));
  fs.appendFileSync(
    path.join(dir, 'gh-calls.jsonl'),
    `${JSON.stringify({ at: new Date().toISOString(), method, path: endpoint, body, status: result.out === NOT_FOUND ? 404 : 200 })}\n`,
  );
  return result.out;
});
if (out === NOT_FOUND) fail('gh: Not Found (HTTP 404)');
console.log(JSON.stringify(out));
