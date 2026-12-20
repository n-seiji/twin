import { describe, expect, it } from 'vitest';
import { redact } from '../src/core/redact';

describe('redact', () => {
  it.each([
    ['ANTHROPIC_API_KEY=sk-ant-api03-abcDEF_123-xyz', 'sk-ant-'],
    ['token ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'ghp_'],
    ['gho_abcdefghijklmnopqrstuvwxyz0123456789', 'gho_'],
    ['ghs_abcdefghijklmnopqrstuvwxyz0123456789', 'ghs_'],
    [
      'github_pat_11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz0123456789',
      'github_pat_',
    ],
    ['curl -H "Authorization: Bearer abc.def-ghi=="', 'abc.def-ghi'],
    ['Authorization: Basic dXNlcjpwYXNz', 'dXNlcjpwYXNz'],
    ['xoxb-123456789012-abcdefghijkl', 'xoxb-'],
    ['AKIAABCDEFGHIJKLMNOP', 'AKIAABCDEFGHIJKLMNOP'],
  ])('%s', (text, secret) => {
    const out = redact(text);
    expect(out).not.toContain(secret);
    expect(out).toContain('[秘匿]');
  });

  it('設定された API キーの値も、プロセスにあれば伏せる', () => {
    expect(
      redact('key is my-very-secret-value-12345', [
        'my-very-secret-value-12345',
      ]),
    ).toBe('key is [秘匿]');
  });

  const hex = '0123456789abcdef0123456789abcdef01234567';
  it.each([
    `Authorization: token ${hex}`,
    `curl -H "X: y" -u token ${hex} https://api.github.com`,
    `Bearer ${hex}`,
    `GH_TOKEN=${hex} gh api user`,
    `export GITHUB_TOKEN="${hex}"`,
  ])('古い形式の 40 桁のトークンは、印のある書き方なら伏せる: %s', (text) => {
    expect(redact(text)).not.toContain(hex);
  });

  it('印の無い 40 桁の 16 進（コミットの sha）は残す', () => {
    const text = `HEAD は ${hex}（PR の先頭 ${hex.slice(0, 7)}）`;
    expect(redact(text)).toBe(text);
    expect(redact(`git rev-parse HEAD\n${hex}`)).toContain(hex);
  });

  it('秘密でない文はそのまま返す', () => {
    const text = 'Bash gh pr view 5 --json title // ticket me/app#1';
    expect(redact(text)).toBe(text);
  });
});
