import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { constants } from 'node:os';

// exFAT など、ハードリンクが使えないボリュームでの初回作成。
// open が失敗した時点では自分のファイルはない。途中で別のファイルになっても消さない。
function createDirect(file: string, contents: string | Buffer): void {
  const fd = fs.openSync(file, 'wx', 0o600);
  let created: fs.BigIntStats | undefined;
  try {
    try {
      fs.writeFileSync(fd, contents);
      fs.fsyncSync(fd);
    } finally {
      // exFAT と FAT32 の inode は、空のうちは仮の値で、書くと変わる。閉じる直前のものを比べる。
      created = fs.fstatSync(fd, { bigint: true });
      fs.closeSync(fd);
    }
  } catch (error) {
    const now = fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
    if (created && now && now.dev === created.dev && now.ino === created.ino)
      fs.unlinkSync(file);
    throw error;
  }
}

/** 実体と同じフォルダで書き終えてから差し替える。リンク切れは新規作成とみなさない。 */
export function replaceFile(
  file: string,
  contents: string | Buffer,
  { create = false, exclusive = false, replaceEntry = false } = {},
): void {
  const usePath =
    replaceEntry ||
    exclusive ||
    (create && !fs.lstatSync(file, { throwIfNoEntry: false }));
  const target = usePath ? file : fs.realpathSync(file);
  // create はアプリが作る記録（道具の引数や発言が入る）。いつも本人だけが読めるようにする。
  // 種類の定義は従来の writeFile + rename と同じく、リンク自体を既定の mode で置き換える。
  const mode =
    (replaceEntry && !create) || exclusive
      ? undefined
      : create
        ? 0o600
        : fs.statSync(target).mode & 0o777;
  const tmp = path.join(path.dirname(target), `.twin-${randomUUID()}.tmp`);
  const fd = fs.openSync(tmp, 'wx', replaceEntry && !create ? 0o666 : 0o600);
  try {
    try {
      fs.writeFileSync(fd, contents);
      if (mode !== undefined) fs.fchmodSync(fd, mode);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    // 初回は完成したファイルだけを公開する。先に同名のファイルやリンクができたら EEXIST で譲る。
    if (exclusive) {
      try {
        fs.linkSync(tmp, file);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (!['ENOTSUP', 'EPERM', 'ENOSYS', 'EOPNOTSUPP'].includes(code ?? ''))
          throw error;
        fs.unlinkSync(tmp);
        return createDirect(file, contents);
      }
      fs.unlinkSync(tmp);
      return;
    }
    // rename はフォルダに書ければ通るので、読み取り専用や消えたファイルも直前に確認する。
    if (!usePath) fs.accessSync(target, fs.constants.W_OK);
    fs.renameSync(tmp, target);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

export function writeAdvice(
  code: string | undefined,
  target = 'ファイルとフォルダ',
): string {
  switch (code) {
    case 'ENOSPC':
      return 'ディスクの空き容量を増やしてください。';
    case 'EROFS':
      return 'ディスクの読み取り専用を解除してください。';
    case 'ENOTDIR':
    case 'EEXIST':
      return '同じ名前のファイルを別の場所に移してください。';
    case 'EPERM':
      return 'Finder の「情報を見る」で「ロック」を解除してください。';
    case 'EACCES':
      return (
        'Finder の「情報を見る」で' +
        target +
        'の書き込み権限を確認してください。'
      );
    default:
      return (
        '保存先のディスクとフォルダを確認してください（' +
        (code ?? '原因不明') +
        '）。'
      );
  }
}

/** 設定の中身やパーサーの例外を記録しないよう、書き込み操作だけを囲む。 */
export function saveFile(
  what: string,
  write: () => void,
  context?: { file: string; impact: string },
): void {
  try {
    write();
  } catch (error) {
    // 認証や会話の例外本文には秘密が含まれ得る。保存先が分かる場合はパスと原因コードだけを記録する。
    if (context) {
      const cause = (error as NodeJS.ErrnoException | null)?.code;
      const code =
        typeof cause === 'string' && Object.hasOwn(constants.errno, cause)
          ? cause
          : undefined;
      console.error(context.file, code);
      throw new Error(
        what + 'を保存できませんでした。' + context.impact + writeAdvice(code),
      );
    }
    const { code, message } = error as NodeJS.ErrnoException;
    if (
      code !== 'EPERM' &&
      code !== 'EACCES' &&
      code !== 'ENOSPC' &&
      code !== 'EROFS'
    )
      throw error;
    console.error(message);
    throw new Error(what + 'を保存できませんでした。' + writeAdvice(code));
  }
}

/** ファイルの入出力の失敗か（プログラムの間違いの例外と区別する） */
export const isFileError = (error: unknown): boolean =>
  error instanceof Error &&
  'code' in error &&
  typeof error.code === 'string' &&
  Object.hasOwn(constants.errno, error.code);
