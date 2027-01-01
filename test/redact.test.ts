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

  it.each([
    '-----BEGIN PRIVATE KEY----- で始まる行を検出して。\nテストも足して。',
    '-----BEGIN OPENSSH PRIVATE KEY-----\nが目印です。',
    '-----BEGIN PRIVATE KEY----- から -----END PRIVATE KEY----- まで。後ろは abcdefghijklmnop。',
    '-----BEGIN PUBLIC KEY-----\nYWJjZGVmZzEyMzQ=\n-----END PUBLIC KEY-----',
    '-----BEGIN CERTIFICATE-----\nYWJjZGVmZzEyMzQ=\n-----END CERTIFICATE-----',
  ])('秘密鍵の説明や公開情報を削らない %s', (text) =>
    expect(redact(text)).toBe(text),
  );

  it('暗号化した秘密鍵をヘッダーから伏せ、後ろの文は残す', () => {
    expect(
      redact(
        '前\n-----BEGIN RSA PRIVATE KEY-----\r\nProc-Type: 4,ENCRYPTED\r\nDEK-Info: ABC\r\n\r\nYWJjZGVmZzEyMzQ=\r\n-----END RSA PRIVATE KEY-----\n後',
      ),
    ).toBe('前\n[秘匿]\n後');
    expect(redact('-----BEGIN PRIVATE KEY-----\nYWJjZGVmZzEyMzQ=')).toBe(
      '[秘匿]',
    );
  });

  it('JSON・環境変数・引用・差分・行番号や空行を含む秘密鍵を末尾まで伏せる', () => {
    const lines = [
      '-----BEGIN PRIVATE KEY-----',
      'ZHVtbXktcHJpdmF0ZS1rZXktZmlyc3Q=',
      'c2Vjb25kZHVtbXlrZXlicmVhaw==',
      '-----END PRIVATE KEY-----',
    ];
    for (const key of [
      JSON.stringify(lines.join('\n')),
      JSON.stringify(JSON.stringify(lines.join('\n'))),
      'KEY="' + lines.join('\\n') + '"',
      lines.join(' '),
      lines.join('\n\n'),
      lines.map((l) => '> ' + l).join('\n'),
      lines.map((l) => '+' + l).join('\n'),
      lines.map((l, i) => i + '\t' + l).join('\n'),
      lines.map((l) => "'" + l + "\\n'").join(' +\n'),
    ]) {
      const result = redact('前文\n' + key + '\n後文');
      expect(result).toContain('[秘匿]');
      expect(result).not.toContain('ZHVt');
      expect(result).not.toContain('c2Vj');
      expect(result).not.toContain('END PRIVATE');
      expect(result).toContain('後文');
    }
  });
  it.each(['-', '# ', '// ', '","', '|', '<br>', '...'])(
    '終端まである鍵は間の記号 %s にかかわらず本体を伏せる',
    (separator) => {
      const key = [
        '-----BEGIN RSA PRIVATE KEY-----',
        'YWJjZGVmZzEyMzQ=',
        '-----END RSA PRIVATE KEY-----',
      ].join(separator);
      expect(redact('前' + key + '後')).toBe('前[秘匿]後');
    },
  );

  it('秘密鍵が途中で切れたら本体だけを伏せ、同じ行の注釈と後の文を残す', () => {
    const head = '-----BEGIN OPENSSH PRIVATE KEY-----\n';
    const line = 'YWJjZGVmZ2hpamtsbW5vcA';
    expect(redact(head + '-' + line + '\n-' + line + '…後')).toBe('[秘匿]…後');
    expect(redact(head + line + '…（省略）\n次の行')).toBe(
      '[秘匿]…（省略）\n次の行',
    );
    expect(redact(head + line + '\n' + line + '...\n後ろの文')).toBe(
      '[秘匿]...\n後ろの文',
    );
    expect(redact((head + line + '!\n').repeat(1000))).toBe(
      '[秘匿]!\n'.repeat(1000),
    );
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
