import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** 実体と同じフォルダで書き終えてから差し替える。リンク切れは新規作成とみなさない。 */
export function replaceFile(
  file: string,
  contents: string,
  { create = false } = {},
): void {
  const missing = create && !fs.lstatSync(file, { throwIfNoEntry: false });
  const target = missing ? file : fs.realpathSync(file);
  // create はアプリが作る記録（道具の引数や発言が入る）。いつも本人だけが読めるようにする。
  const mode = create ? 0o600 : fs.statSync(target).mode & 0o777;
  const tmp = path.join(path.dirname(target), `.twin-${randomUUID()}.tmp`);
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, contents);
      fs.fchmodSync(fd, mode);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    // rename はフォルダに書ければ通るので、読み取り専用や消えたファイルも直前に確認する。
    if (!missing) fs.accessSync(target, fs.constants.W_OK);
    fs.renameSync(tmp, target);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}
