import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { replaceFile } from '../src/core/atomic-file';

describe('replaceFile', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-replace-'));
    file = path.join(dir, 'config.yaml');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('リンクを残し、実体の隣に書き終えてから権限を保って差し替える', () => {
    const folder = path.join(dir, 'settings');
    fs.mkdirSync(folder);
    const target = path.join(folder, 'original');
    fs.writeFileSync(target, '保存前');
    fs.chmodSync(target, 0o640);
    fs.symlinkSync('settings/original', file);
    const before = fs.statSync(target);
    const sync = fs.fsyncSync;
    const flushed = vi.spyOn(fs, 'fsyncSync').mockImplementationOnce((fd) => {
      expect(fs.readFileSync(target, 'utf8')).toBe('保存前');
      const tmp = fs.readdirSync(folder).find((name) => name !== 'original')!;
      expect(fs.readFileSync(path.join(folder, tmp), 'utf8')).toBe('保存後');
      expect(fs.statSync(path.join(folder, tmp)).ino).toBe(
        fs.fstatSync(fd).ino,
      );
      sync(fd);
    });

    replaceFile(file, '保存後');

    expect(flushed).toHaveBeenCalledOnce();
    expect(fs.readlinkSync(file)).toBe('settings/original');
    expect(fs.readFileSync(file, 'utf8')).toBe('保存後');
    expect(fs.statSync(target).ino).not.toBe(before.ino);
    expect(fs.statSync(target).mode & 0o777).toBe(0o640);
    expect(fs.readdirSync(folder)).toEqual(['original']);
  });

  it.each(['fsyncSync', 'renameSync'] as const)(
    '%s が失敗したら元を残し、一時ファイルを消す',
    (step) => {
      fs.writeFileSync(file, '保存前');
      vi.spyOn(fs, step).mockImplementationOnce(() => {
        throw new Error('保存失敗');
      });
      expect(() => replaceFile(file, '保存後')).toThrow('保存失敗');
      expect(fs.readFileSync(file, 'utf8')).toBe('保存前');
      expect(fs.readdirSync(dir)).toEqual(['config.yaml']);
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    '読み取り専用のファイルを置き換えない',
    () => {
      fs.writeFileSync(file, '保存前', { mode: 0o400 });
      expect(() => replaceFile(file, '保存後')).toThrow();
      expect(fs.readFileSync(file, 'utf8')).toBe('保存前');
      expect(fs.readdirSync(dir)).toEqual(['config.yaml']);
    },
  );

  it('作成を指定しなければ無いファイルは作らず、JSONL はいつも本人だけが読める', () => {
    expect(() => replaceFile(file, '保存後')).toThrow();
    expect(fs.readdirSync(dir)).toEqual([]);
    const log = path.join(dir, 'log.jsonl');
    replaceFile(log, '{}\n', { create: true });
    expect(fs.readFileSync(log, 'utf8')).toBe('{}\n');
    expect(fs.statSync(log).mode & 0o777).toBe(0o600);
    fs.chmodSync(log, 0o644);
    replaceFile(log, '{}\n', { create: true });
    expect(fs.statSync(log).mode & 0o777).toBe(0o600);
  });

  it('リンク切れは作成を指定しても上書きしない', () => {
    fs.symlinkSync('missing', file);
    expect(() => replaceFile(file, '保存後', { create: true })).toThrow();
    expect(fs.readlinkSync(file)).toBe('missing');
    expect(fs.readdirSync(dir)).toEqual(['config.yaml']);
  });
});
