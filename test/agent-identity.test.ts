import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assertPrivateKey, mintAgentToken } from '../src/core/agent-identity';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: unknown;
  signal?: AbortSignal;
}

/** 応答を順に返す偽の fetch */
function fakeFetch(responses: { status: number; json?: unknown }[]) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    calls.push({
      signal: init.signal ?? undefined,
      method: init.method ?? 'GET',
      url,
      headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    const r = responses.shift() ?? { status: 500 };
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status });
  }) as unknown as typeof fetch;
  return { f, calls };
}

const b64 = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString());

describe('mintAgentToken', () => {
  const ok = () => [
    { status: 200, json: { id: 4242 } },
    {
      status: 201,
      json: { token: 'ghs_minted', expires_at: '2026-01-01T01:00:00Z' },
    },
  ];

  it('RS256 の JWT（iat は 60 秒前、exp は 9 分後、iss は App ID）で、リポジトリの installation を引き、そのリポジトリだけに絞ったトークンを作る', async () => {
    const { f, calls } = fakeFetch(ok());
    const r = await mintAgentToken({
      appId: '12345',
      privateKey: pem,
      repo: 'me/app',
      fetch: f,
      now: () => NOW,
    });
    expect(r).toEqual({
      token: 'ghs_minted',
      expiresAt: '2026-01-01T01:00:00Z',
    });

    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ['GET', 'https://api.github.com/repos/me/app/installation'],
      ['POST', 'https://api.github.com/app/installations/4242/access_tokens'],
    ]);
    expect(calls[1]?.body).toEqual({
      repositories: ['app'],
      permissions: { contents: 'write', pull_requests: 'write' },
    });

    const auth = calls[0]?.headers.Authorization ?? '';
    expect(calls[1]?.headers.Authorization).toBe(auth);
    const [h, p, s] = auth.replace('Bearer ', '').split('.') as [
      string,
      string,
      string,
    ];
    expect(b64(h)).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(b64(p)).toEqual({
      iat: NOW / 1000 - 60,
      exp: NOW / 1000 + 9 * 60,
      iss: '12345',
    });
    expect(
      verify(
        'RSA-SHA256',
        Buffer.from(`${h}.${p}`),
        publicKey,
        Buffer.from(s, 'base64url'),
      ),
    ).toBe(true);
  });

  it('App がそのリポジトリに入っていなければ（404）、入れる手順を日本語で返す', async () => {
    const { f } = fakeFetch([{ status: 404 }]);
    await expect(
      mintAgentToken({ appId: '1', privateKey: pem, repo: 'me/app', fetch: f }),
    ).rejects.toThrow('GitHub App が me/app に入っていません');
  });

  it('鍵か App ID が違えば（401）、その旨を日本語で返す', async () => {
    const { f } = fakeFetch([{ status: 401 }]);
    await expect(
      mintAgentToken({ appId: '1', privateKey: pem, repo: 'me/app', fetch: f }),
    ).rejects.toThrow('App ID か秘密鍵が正しくありません');
  });

  it('それ以外の失敗は、どちらの呼び出しかとステータスを返す', async () => {
    const { f } = fakeFetch([
      { status: 200, json: { id: 1 } },
      { status: 422, json: { message: 'bad' } },
    ]);
    await expect(
      mintAgentToken({ appId: '1', privateKey: pem, repo: 'me/app', fetch: f }),
    ).rejects.toThrow(/トークンの発行.*422/);
  });

  it.each([
    ['token が空', { token: '', expires_at: '2026-01-01T01:00:00Z' }],
    ['token が無い', { expires_at: '2026-01-01T01:00:00Z' }],
    ['expires_at が読めない', { token: 'ghs_x', expires_at: 'soon' }],
    ['expires_at が無い', { token: 'ghs_x' }],
  ])('応答の %s ときは、トークンとして使わず失敗する', async (_, json) => {
    const { f } = fakeFetch([
      { status: 200, json: { id: 1 } },
      { status: 201, json },
    ]);
    await expect(
      mintAgentToken({ appId: '1', privateKey: pem, repo: 'me/app', fetch: f }),
    ).rejects.toThrow('トークンの応答が正しくありません');
  });

  it('どの呼び出しにも 20 秒の期限が付き、呼び出し側の中止も効く', async () => {
    const own = fakeFetch(ok());
    await mintAgentToken({
      appId: '1',
      privateKey: pem,
      repo: 'me/app',
      fetch: own.f,
    });
    for (const c of own.calls) {
      expect(c.signal).toBeDefined();
      expect(c.signal?.aborted).toBe(false);
    }

    const ac = new AbortController();
    const withSignal = fakeFetch(ok());
    await mintAgentToken({
      appId: '1',
      privateKey: pem,
      repo: 'me/app',
      fetch: withSignal.f,
      signal: ac.signal,
    });
    ac.abort();
    for (const c of withSignal.calls) expect(c.signal?.aborted).toBe(true);
  });

  it('期限を過ぎたときは、何が起きたか日本語で返す', async () => {
    const f = (async () => {
      throw new DOMException('timed out', 'TimeoutError');
    }) as unknown as typeof fetch;
    await expect(
      mintAgentToken({ appId: '1', privateKey: pem, repo: 'me/app', fetch: f }),
    ).rejects.toThrow('20 秒');
  });

  it('秘密鍵が読めなければ、API を呼ぶ前に失敗する', async () => {
    const { f, calls } = fakeFetch([]);
    await expect(
      mintAgentToken({
        appId: '1',
        privateKey: 'not a key',
        repo: 'me/app',
        fetch: f,
      }),
    ).rejects.toThrow('秘密鍵');
    expect(calls).toHaveLength(0);
  });
});

describe('assertPrivateKey', () => {
  it('RSA の秘密鍵だけを受け付ける', () => {
    expect(() => assertPrivateKey(pem)).not.toThrow();
    expect(() => assertPrivateKey('hello')).toThrow('秘密鍵');
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' })
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString();
    expect(() => assertPrivateKey(ec)).toThrow('RSA');
  });
});

describe('config.yaml の agentApp', () => {
  it('App ID があれば残し（前後の空白は除く）、空や無ければ項目ごと無くす', async () => {
    const { normalizeConfig } = await import('../src/core/home');
    expect(
      normalizeConfig({ agentApp: { appId: ' 12345 ' } }).agentApp,
    ).toEqual({
      appId: '12345',
    });
    expect('agentApp' in normalizeConfig({ agentApp: { appId: ' ' } })).toBe(
      false,
    );
    expect('agentApp' in normalizeConfig({})).toBe(false);
  });
});
