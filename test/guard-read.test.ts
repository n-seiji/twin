import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decide,
  OWNER_CREDENTIAL_PATHS,
  type GuardContext,
} from '../src/core/guard';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-guard-read-'));
const workspace = path.join(tmp, 'ws');
const twinHome = path.join(tmp, 'twin-home');
fs.mkdirSync(workspace);
fs.mkdirSync(twinHome);
fs.writeFileSync(path.join(workspace, 'a.ts'), '');
fs.symlinkSync(twinHome, path.join(workspace, 'link-to-home'));
const ctx: GuardContext = { workspace, baseBranch: 'main', twinHome };
const home = os.homedir();
const MESSAGE = '本人の資格情報と分身の記録は読めません';

const denied = (tool: string, input: Record<string, unknown>) =>
  decide(tool, input, ctx);

describe('本人の資格情報と分身の記録は、読む道具でも読めない', () => {
  const secrets = [
    '.ssh/id_ed25519',
    '.gnupg/private-keys-v1.d',
    '.config/gh/hosts.yml',
    '.git-credentials',
    '.netrc',
    '.docker/config.json',
    '.aws/credentials',
    '.npmrc',
    'Library/Keychains/login.keychain-db',
  ].map((p) => path.join(home, p));

  it('一覧は、サンドボックスの denyRead と同じ定数から作る', () => {
    expect(OWNER_CREDENTIAL_PATHS).toEqual(
      expect.arrayContaining(
        ['.ssh', '.gnupg', '.aws', '.npmrc'].map((p) => path.join(home, p)),
      ),
    );
  });

  it.each(secrets)('Read / LS / NotebookRead: %s', (file) => {
    for (const [tool, input] of [
      ['Read', { file_path: file }],
      ['LS', { path: file }],
      ['NotebookRead', { notebook_path: file }],
    ] as const)
      expect(denied(tool, input)).toEqual({
        behavior: 'deny',
        reason: MESSAGE,
      });
  });

  it.each(secrets)('Grep / Glob の path: %s', (file) => {
    expect(denied('Grep', { pattern: 'x', path: file }).behavior).toBe('deny');
    expect(denied('Glob', { pattern: '*', path: file }).behavior).toBe('deny');
  });

  it('~ で書いても、相対で書いても、同じ', () => {
    expect(denied('Read', { file_path: '~/.ssh/id_rsa' }).behavior).toBe(
      'deny',
    );
    const rel = path.relative(workspace, path.join(home, '.ssh/id_rsa'));
    expect(denied('Read', { file_path: rel }).behavior).toBe('deny');
  });

  it('Glob の pattern が絶対パスや ~ で始まるときも見る', () => {
    expect(denied('Glob', { pattern: '~/.ssh/*' }).behavior).toBe('deny');
    expect(
      denied('Glob', { pattern: path.join(home, '.aws/**') }).behavior,
    ).toBe('deny');
    expect(denied('Grep', { pattern: 'x', glob: '~/.ssh/*' }).behavior).toBe(
      'deny',
    );
  });

  it('資格情報を含む親（~）を再帰して探すことも断る', () => {
    expect(denied('Grep', { pattern: 'x', path: home }).behavior).toBe('deny');
    expect(denied('Glob', { pattern: '~/**/id_rsa' }).behavior).toBe('deny');
  });

  it('TWIN_HOME（分身の記録）も読めない', () => {
    expect(
      denied('Read', { file_path: path.join(twinHome, 'approvals.json') }),
    ).toMatchObject({ behavior: 'deny', reason: MESSAGE });
  });

  it('ワークスペースの中のリンクが、TWIN_HOME を指していても読めない', () => {
    expect(
      denied('Read', {
        file_path: path.join(workspace, 'link-to-home', 'x'),
      }).behavior,
    ).toBe('deny');
    expect(
      denied('Grep', { pattern: 'x', path: 'link-to-home' }).behavior,
    ).toBe('deny');
  });

  it.skipIf(!fs.existsSync(path.join(home, '.ssh')))(
    'ワークスペースの中のリンクが、~/.ssh を指していても読めない',
    () => {
      const link = path.join(workspace, 'link-to-ssh');
      fs.symlinkSync(path.join(home, '.ssh'), link);
      expect(
        denied('Read', { file_path: path.join(link, 'config') }).behavior,
      ).toBe('deny');
    },
  );

  it('ふつうの読み取りは通す（ワークスペース、~/.gitconfig、/etc）', () => {
    for (const [tool, input] of [
      ['Read', { file_path: 'a.ts' }],
      ['Read', { file_path: path.join(workspace, 'a.ts') }],
      ['Read', { file_path: path.join(home, '.gitconfig') }],
      ['Read', { file_path: '/etc/hosts' }],
      ['Grep', { pattern: 'x' }],
      ['Grep', { pattern: 'x', path: workspace, glob: '*.ts' }],
      ['Glob', { pattern: '**/*.ts' }],
      ['Glob', { pattern: '*.ts', path: workspace }],
      ['LS', { path: workspace }],
    ] as const)
      expect(denied(tool, input).behavior).toBe('allow');
  });
});
