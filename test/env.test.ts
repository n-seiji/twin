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

  it('サブスクリプションでは、API キーが保存されていても渡さない', () => {
    const env = buildAgentEnv(
      { mode: 'subscription', apiKey: 'sk-saved' },
      base,
    );
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('API キーのモードでは、保存した API キーだけを渡す', () => {
    const env = buildAgentEnv({ mode: 'apiKey', apiKey: 'sk-saved' }, base);
    expect(env.ANTHROPIC_API_KEY).toBe('sk-saved');
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
  });

  it('費用のかかるテストを起動する変数は渡さない（分身が自分のリポジトリでテストを走らせても、分身が入れ子で動かない）', () => {
    const env = buildAgentEnv(
      { mode: 'subscription' },
      { ...base, TWIN_E2E: 'me/app#1', TWIN_LIVE: '1' },
    );
    expect(env.TWIN_E2E).toBeUndefined();
    expect(env.TWIN_LIVE).toBeUndefined();
  });

  it('twin 自身のデータの場所とデバッグポートは渡さない（エージェントが twin の開発用アプリを起動しても、本物のデータを触らない）', () => {
    const env = buildAgentEnv(
      { mode: 'subscription' },
      { ...base, TWIN_HOME: '/Users/me/.twin', TWIN_CDP_PORT: '9222' },
    );
    expect(env.TWIN_HOME).toBeUndefined();
    expect(env.TWIN_CDP_PORT).toBeUndefined();
  });

  it('mise の shims を PATH に足す', () => {
    const env = buildAgentEnv({ mode: 'subscription' }, base);
    expect(env.PATH?.split(path.delimiter)).toContain(
      path.join(process.env.HOME ?? '', '.local/share/mise/shims'),
    );
  });
});

describe('gh の認証', () => {
  it('渡されたトークンを GH_TOKEN に入れる（サンドボックスの中では gh がキーチェーンを読めない）', () => {
    const env = buildAgentEnv({ mode: 'subscription' }, base, {
      ghToken: 'gho_abc',
    });
    expect(env.GH_TOKEN).toBe('gho_abc');
  });
  it('実行ごとのディレクトリを渡されたら、gh の設定とキャッシュをそこに向ける（共有の場所に書かせない）', () => {
    const env = buildAgentEnv({ mode: 'subscription' }, base, {
      ghToken: 'gho_abc',
      runDir: '/tmp/twin-run-x',
    });
    // gh の設定の場所（~/.config/gh）はサンドボックスの中から読めないので、書ける場所に向ける
    expect(env.GH_CONFIG_DIR).toBe('/tmp/twin-run-x/gh');
    expect(env.npm_config_store_dir).toBe('/tmp/twin-run-x/pnpm-store');
    // pnpm 11 以降は npm_config_ ではなく pnpm_config_ を読む
    expect(env.pnpm_config_store_dir).toBe('/tmp/twin-run-x/pnpm-store');
    expect(env.npm_config_cache).toBe('/tmp/twin-run-x/npm-cache');
    expect(env.pnpm_config_cache_dir).toBe('/tmp/twin-run-x/pnpm-cache');
    expect(env.XDG_CACHE_HOME).toBe('/tmp/twin-run-x/cache');
    expect(env.XDG_STATE_HOME).toBe('/tmp/twin-run-x/state');
  });
  it('実行ごとのディレクトリが無ければ、キャッシュの場所には触れない', () => {
    const env = buildAgentEnv({ mode: 'subscription' }, base);
    expect(env.XDG_CACHE_HOME).toBeUndefined();
    expect(env.npm_config_store_dir).toBeUndefined();
  });
  it('渡されなければ、シェルに残っていた GH_TOKEN もそのまま（変えない）', () => {
    expect(
      buildAgentEnv({ mode: 'subscription' }, { ...base, GH_TOKEN: 'x' })
        .GH_TOKEN,
    ).toBe('x');
    expect(
      buildAgentEnv({ mode: 'subscription' }, base).GH_TOKEN,
    ).toBeUndefined();
  });
});

describe('augmentedPath', () => {
  it('元の PATH の順序を保ち、重複を足さない', () => {
    const result = augmentedPath('/opt/homebrew/bin:/usr/bin').split(
      path.delimiter,
    );
    expect(result.slice(0, 2)).toEqual(['/opt/homebrew/bin', '/usr/bin']);
    expect(result.filter((p) => p === '/usr/bin')).toHaveLength(1);
  });
});
