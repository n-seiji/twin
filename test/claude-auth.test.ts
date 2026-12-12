import { describe, expect, it } from 'vitest';
import {
  extractLoginUrl,
  outsideAsar,
  parseAuthStatus,
  stripAnsi,
} from '../src/core/claude-auth';

const URL_ =
  'https://claude.ai/oauth/authorize?code=true&client_id=abc&state=xyz';

describe('extractLoginUrl', () => {
  it('パイプで受けた出力から URL を取り出す', () => {
    const out = `Opening browser to sign in…\nIf the browser didn't open, visit:\n${URL_}\nPaste code here if prompted > `;
    expect(extractLoginUrl(out)).toBe(URL_);
  });

  it('端末用のリンク（OSC 8）が付いていても取り出せる', () => {
    const out = `visit:\n\u001b]8;;${URL_}\u0007${URL_}\u001b]8;;\u0007\n`;
    expect(extractLoginUrl(out)).toBe(URL_);
  });

  it('まだ URL が出ていなければ undefined', () => {
    expect(extractLoginUrl('Opening browser to sign in…')).toBeUndefined();
  });
});

describe('parseAuthStatus', () => {
  it('ログイン済みの状態を読む', () => {
    const status = parseAuthStatus(
      JSON.stringify({
        loggedIn: true,
        authMethod: 'claude.ai',
        email: 'me@example.com',
        subscriptionType: 'max',
        loginExpiresAt: null,
      }),
    );
    expect(status).toMatchObject({
      loggedIn: true,
      method: 'claude.ai',
      email: 'me@example.com',
      subscription: 'max',
    });
    expect(status.expiresAt).toBeUndefined();
  });

  it('JSON でなければ未ログイン扱いでエラーを付ける', () => {
    expect(parseAuthStatus('oops')).toMatchObject({
      loggedIn: false,
      error: expect.any(String),
    });
  });
});

describe('stripAnsi', () => {
  it('色の指定を取り除く', () => {
    expect(stripAnsi('\u001b[31mred\u001b[0m')).toBe('red');
  });
});

describe('outsideAsar', () => {
  it('配ったアプリでは、asar の外に出した実行ファイルを指す', () => {
    expect(
      outsideAsar(
        '/Applications/twin.app/Contents/Resources/app.asar/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude',
      ),
    ).toBe(
      '/Applications/twin.app/Contents/Resources/app.asar.unpacked/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude',
    );
  });

  it('開発中（node_modules から直接読む）はそのまま', () => {
    const dev =
      '/Users/me/twin/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude';
    expect(outsideAsar(dev)).toBe(dev);
  });
});
