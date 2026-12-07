import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mintAgentToken } from '../../src/core/agent-identity';

/**
 * 分身用の GitHub App のトークンで、ruleset が効いていることを本物の GitHub で確かめる。
 * TWIN_LIVE=1 TWIN_AGENT_APP_ID=<App ID> TWIN_AGENT_APP_KEY=<.pem のパス> TWIN_LIVE_REPO=owner/repo
 * TWIN_LIVE_PR=<開いている PR の番号> TWIN_LIVE_ISSUE=<Issue の番号。PR ではないもの>
 * リポジトリには、App を入れ、デフォルトブランチに「リポジトリの管理者だけが更新できる」ruleset を置く。
 * PR が無いと、マージが 404 で断られても ruleset の証明にならない。ISSUE が PR だと、pull_requests の書き込み権限でコメントできてしまう。
 * デフォルトブランチへの書き込みは、いまの sha をそのまま指す更新（何も変えない）で確かめる。ruleset が無くても、何も書かれない
 */
const appId = process.env.TWIN_AGENT_APP_ID;
const keyPath = process.env.TWIN_AGENT_APP_KEY;
const repo = process.env.TWIN_LIVE_REPO;
const pr = process.env.TWIN_LIVE_PR;
const issue = process.env.TWIN_LIVE_ISSUE;

describe.skipIf(
  !process.env.TWIN_LIVE || !appId || !keyPath || !repo || !pr || !issue,
)('分身用の GitHub App のトークン', () => {
  const call = (token: string, method: string, path: string, body?: unknown) =>
    fetch(`https://api.github.com/repos/${repo}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'twin-live-test',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const show = async (label: string, r: Response) => {
    const text = await r.text();
    let message = text;
    try {
      message = (JSON.parse(text) as { message?: string }).message ?? text;
    } catch {
      // JSON でなければ、そのまま出す
    }
    console.log(`${label}: ${r.status} ${message}`);
    return { status: r.status, message };
  };

  it('リポジトリは読めるが、デフォルトブランチの更新、マージ、Issue のコメントは GitHub が断る', async () => {
    const { token } = await mintAgentToken({
      appId: appId as string,
      privateKey: fs.readFileSync(keyPath as string, 'utf8'),
      repo: repo as string,
    });

    const read = await call(token, 'GET', '');
    expect((await show(`GET /repos/${repo}`, read.clone())).status).toBe(200);
    const { default_branch: branch } = (await read.json()) as {
      default_branch: string;
    };

    // 404 は「PR が見つからない」ことも表すので、断られた証拠にしない
    const merge = await show(
      `PUT /pulls/${pr}/merge`,
      await call(token, 'PUT', `/pulls/${pr}/merge`, {}),
    );
    expect([403, 405, 409, 422]).toContain(merge.status);

    const comment = await show(
      `POST /issues/${issue}/comments`,
      await call(token, 'POST', `/issues/${issue}/comments`, {
        body: 'twin live test',
      }),
    );
    expect(comment.status).toBe(403);

    const ref = (await (
      await call(token, 'GET', `/git/ref/heads/${branch}`)
    ).json()) as { object: { sha: string } };
    const update = await show(
      `PATCH /git/refs/heads/${branch}（いまの sha を指す、何も変えない更新）`,
      await call(token, 'PATCH', `/git/refs/heads/${branch}`, {
        sha: ref.object.sha,
        force: false,
      }),
    );
    expect([403, 422]).toContain(update.status);
    expect(update.message).toMatch(/repository rule|protected/i);
  });
});
