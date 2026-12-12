import { createPrivateKey, sign } from 'node:crypto';

/**
 * エージェント専用の GitHub App の身元。エージェントを呼ぶたびに、そのリポジトリだけに絞った installation トークンを作る。
 * 本人のトークンと違い、ruleset（ベースブランチは本人だけが更新できる）がこのトークンには効く。
 */

const API = 'https://api.github.com';
/** JWT の有効期間の上限は 10 分。時計のずれを見込んで、iat は 60 秒前、exp は 9 分後にする */
const JWT_BACK_SECONDS = 60;
const JWT_LIFETIME_SECONDS = 9 * 60;
/** GitHub が応答しないときに、実行を待たせ続けない */
const REQUEST_TIMEOUT_MS = 20_000;

export interface AgentToken {
  token: string;
  /** ISO 8601 */
  expiresAt: string;
}

export interface MintOptions {
  appId: string;
  privateKey: string;
  /** owner/repo */
  repo: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** 実行の中止 */
  signal?: AbortSignal;
}

/** 秘密鍵として読めて、RSA であることを確かめる。保存の前と、トークンを作る前に使う */
export function assertPrivateKey(pem: string) {
  let key;
  try {
    key = createPrivateKey(pem);
  } catch {
    throw new Error(
      '秘密鍵として読めませんでした。GitHub App の設定で作った .pem のファイルを選んでください',
    );
  }
  if (key.asymmetricKeyType !== 'rsa')
    throw new Error(
      '秘密鍵が RSA ではありません。GitHub App の設定で作った .pem のファイルを選んでください',
    );
  return key;
}

const b64url = (v: object) =>
  Buffer.from(JSON.stringify(v)).toString('base64url');

function appJwt(appId: string, pem: string, nowMs: number): string {
  const key = assertPrivateKey(pem);
  const iat = Math.floor(nowMs / 1000) - JWT_BACK_SECONDS;
  const data = `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({
    iat,
    exp: iat + JWT_BACK_SECONDS + JWT_LIFETIME_SECONDS,
    iss: appId,
  })}`;
  return `${data}.${sign('RSA-SHA256', Buffer.from(data), key).toString('base64url')}`;
}

export async function mintAgentToken(o: MintOptions): Promise<AgentToken> {
  const doFetch = o.fetch ?? fetch;
  const jwt = appJwt(o.appId, o.privateKey, (o.now ?? Date.now)());
  const [, name] = o.repo.split('/') as [string, string];
  const call = (method: string, path: string, body?: unknown) =>
    doFetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'twin',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.any([
        AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        ...(o.signal ? [o.signal] : []),
      ]),
    }).catch((error: unknown) => {
      if (error instanceof Error && error.name === 'TimeoutError')
        throw new Error(
          `GitHub が ${REQUEST_TIMEOUT_MS / 1000} 秒以内に応答しませんでした。ネットワークを確かめてください`,
        );
      throw error;
    });

  const found = await call('GET', `/repos/${o.repo}/installation`);
  if (found.status === 404)
    throw new Error(
      `GitHub App が ${o.repo} に入っていません。App の「Install App」から、このリポジトリを選んで入れてください`,
    );
  if (found.status === 401)
    throw new Error(
      'App ID か秘密鍵が正しくありません。設定の「分身用の GitHub App」を確かめてください',
    );
  if (!found.ok)
    throw new Error(
      `GitHub App の installation を調べられませんでした（HTTP ${found.status}）`,
    );
  const { id } = (await found.json()) as { id: number };

  const res = await call('POST', `/app/installations/${id}/access_tokens`, {
    repositories: [name],
    permissions: { contents: 'write', pull_requests: 'write' },
  });
  if (!res.ok)
    throw new Error(
      `GitHub App のトークンの発行に失敗しました（HTTP ${res.status}）。App の権限（Contents と Pull requests の Read and write）を確かめてください`,
    );
  const body = (await res.json()) as { token?: unknown; expires_at?: unknown };
  if (
    typeof body.token !== 'string' ||
    !body.token ||
    typeof body.expires_at !== 'string' ||
    Number.isNaN(Date.parse(body.expires_at))
  )
    throw new Error(
      'GitHub App のトークンの応答が正しくありません（token と expires_at を読めませんでした）',
    );
  return { token: body.token, expiresAt: body.expires_at };
}
