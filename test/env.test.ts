import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { augmentedPath, buildAgentEnv } from '../src/core/env';

const base = {
  PATH: '/usr/bin',
  HOME: '/Users/me',
  ANTHROPIC_API_KEY: 'sk-from-shell',
  ANTHROPIC_AUTH_TOKEN: 'bearer-from-shell',
  CLAUDE_CODE_OAUTH_TOKEN: 'oauth-from-shell',
};

describe('buildAgentEnv', () => {
  it('サブスクリプションでは、シェルに残った API キーを渡さない（従量課金にならない）', () => {
    const env = buildAgentEnv({ mode: 'subscription' }, base);
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(env.HOME).toBe('/Users/me');
  });

  it('サブスクリプションで OAuth トークンが保存されていれば、それを渡す', () => {
    const env = buildAgentEnv({ mode: 'subscription', oauthToken: 'oauth-saved', apiKey: 'sk-saved' }, base);
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('oauth-saved');
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('API キーのモードでは、保存した API キーだけを渡す', () => {
    const env = buildAgentEnv({ mode: 'apiKey', apiKey: 'sk-saved', oauthToken: 'oauth-saved' }, base);
    expect(env.ANTHROPIC_API_KEY).toBe('sk-saved');
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
  });

  it('mise の shims を PATH に足す', () => {
    const env = buildAgentEnv({ mode: 'subscription' }, base);
    expect(env.PATH?.split(path.delimiter)).toContain(path.join(process.env.HOME ?? '', '.local/share/mise/shims'));
  });
});

describe('augmentedPath', () => {
  it('元の PATH の順序を保ち、重複を足さない', () => {
    const result = augmentedPath('/opt/homebrew/bin:/usr/bin').split(path.delimiter);
    expect(result.slice(0, 2)).toEqual(['/opt/homebrew/bin', '/usr/bin']);
    expect(result.filter((p) => p === '/usr/bin')).toHaveLength(1);
  });
});
