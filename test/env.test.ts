import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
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
    expect(env.TMPDIR).toBe('/tmp/twin-run-x/tmp');
    expect(env.CLAUDE_CODE_TMPDIR).toBe('/tmp/twin-run-x/tmp');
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

describe('分身用の GitHub App の身元で動かすとき', () => {
  const ssh = {
    ...base,
    SSH_AUTH_SOCK: '/tmp/agent.sock',
    GIT_ASKPASS: '/usr/bin/askpass',
    SSH_ASKPASS: '/usr/bin/ssh-askpass',
    GITHUB_TOKEN: 'ghp_owner',
    GH_ENTERPRISE_TOKEN: 'ghp_owner_ent',
    GH_TOKEN: 'gho_owner',
  };
  const app = (b: NodeJS.ProcessEnv = ssh) =>
    buildAgentEnv({ mode: 'subscription' }, b, {
      ghToken: 'ghs_app',
      appIdentity: true,
    });
  /** GIT_CONFIG_* の並びを [key, value] の配列にする */
  const gitConfig = (env: Record<string, string | undefined>) =>
    Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => [
      env[`GIT_CONFIG_KEY_${i}`],
      env[`GIT_CONFIG_VALUE_${i}`],
    ]);

  it('本人の資格情報に届く環境変数を外し、GH_TOKEN は App のトークンにする', () => {
    const env = app();
    for (const k of [
      'SSH_AUTH_SOCK',
      'GIT_ASKPASS',
      'SSH_ASKPASS',
      'GITHUB_TOKEN',
      'GH_ENTERPRISE_TOKEN',
    ])
      expect(env[k]).toBeUndefined();
    expect(env.GH_TOKEN).toBe('ghs_app');
  });

  it('名前が資格情報らしい環境変数は、一覧に無いものも外す', () => {
    const env = app({
      ...ssh,
      HOMEBREW_GITHUB_API_TOKEN: 'a',
      GITHUB_PAT: 'b',
      NPM_TOKEN: 'c',
      GITHUB_ENTERPRISE_TOKEN: 'd',
      GH_HOST: 'ghe.example.com',
      GH_CONFIG_DIR: '/Users/me/.config/gh',
      AWS_SECRET_ACCESS_KEY: 'e',
      DB_PASSWORD: 'f',
      MY_CREDENTIALS: 'g',
      LANG: 'ja_JP.UTF-8',
    });
    for (const k of [
      'HOMEBREW_GITHUB_API_TOKEN',
      'GITHUB_PAT',
      'NPM_TOKEN',
      'GITHUB_ENTERPRISE_TOKEN',
      'GH_HOST',
      'GH_CONFIG_DIR',
      'AWS_SECRET_ACCESS_KEY',
      'DB_PASSWORD',
      'MY_CREDENTIALS',
    ])
      expect(env[k], k).toBeUndefined();
    expect(env.LANG).toBe('ja_JP.UTF-8');
    expect(env.PATH).toContain('/usr/bin');
    expect(env.HOME).toBe('/Users/me');
  });

  it('Claude の認証は、これまでどおり auth のとおりに渡す', () => {
    const env = buildAgentEnv({ mode: 'apiKey', apiKey: 'sk-saved' }, ssh, {
      ghToken: 'ghs_app',
      appIdentity: true,
    });
    expect(env.ANTHROPIC_API_KEY).toBe('sk-saved');
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(app().ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('トークンが空なら、本人の GH_TOKEN を残さず失敗する', () => {
    for (const ghToken of [undefined, '']) {
      expect(() =>
        buildAgentEnv({ mode: 'subscription' }, ssh, {
          ghToken,
          appIdentity: true,
        }),
      ).toThrow('App のトークン');
    }
  });

  it('SSH には触れない（SSH_AUTH_SOCK を外すだけで、GIT_SSH_COMMAND は付けない）', () => {
    const env = app();
    expect(env.GIT_SSH_COMMAND).toBeUndefined();
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
  });

  it('origin が SSH でも HTTPS に読み替え、トークンは github.com にだけ環境変数から答える（キーチェーンの helper は空にして外す）', () => {
    const entries = gitConfig(app());
    expect(entries).toEqual([
      ['url.https://github.com/.insteadOf', 'ssh://git@github.com/'],
      ['url.https://github.com/.insteadOf', 'git@github.com:'],
      ['credential.helper', ''],
      [
        'credential.https://github.com.helper',
        '!f() { echo username=x-access-token; echo "password=$GH_TOKEN"; }; f',
      ],
    ]);
  });

  it('git credential fill は、github.com にだけトークンを返す', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-cred-'));
    const env = {
      ...buildAgentEnv(
        { mode: 'subscription' },
        { ...base, HOME: dir },
        {
          ghToken: 'ghs_app',
          appIdentity: true,
        },
      ),
      GIT_CONFIG_NOSYSTEM: '1',
    } as NodeJS.ProcessEnv;
    const fill = (host: string) =>
      spawnSync('git', ['credential', 'fill'], {
        cwd: dir,
        env,
        encoding: 'utf8',
        input: `protocol=https\nhost=${host}\n\n`,
      });
    expect(fill('github.com').stdout).toContain('password=ghs_app');
    const other = fill('example.invalid');
    expect(other.stdout).not.toContain('ghs_app');
    expect(other.stdout).not.toContain('password=');
  });

  it('すでにある GIT_CONFIG_* の後ろに足す（上書きしない）', () => {
    const env = app({
      ...ssh,
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.pager',
      GIT_CONFIG_VALUE_0: 'cat',
    });
    const entries = gitConfig(env);
    expect(entries).toHaveLength(5);
    expect(entries[0]).toEqual(['core.pager', 'cat']);
    expect(entries[1]).toEqual([
      'url.https://github.com/.insteadOf',
      'ssh://git@github.com/',
    ]);
  });

  it('App の身元でなくても、push は HTTPS と本人のトークンで行う（~/.ssh は読めないため）。変数は消さない', () => {
    const env = buildAgentEnv({ mode: 'subscription' }, ssh, {
      ghToken: 'gho_owner',
    });
    expect(env.SSH_AUTH_SOCK).toBe('/tmp/agent.sock');
    expect(env.GITHUB_TOKEN).toBe('ghp_owner');
    expect(env.GH_TOKEN).toBe('gho_owner');
    expect(env.GIT_CONFIG_COUNT).toBe('4');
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
