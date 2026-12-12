import type {
  DiffFile,
  DiffFileStatus,
  DiffHunk,
  DiffLine,
} from '../shared/ticket-diff';

/**
 * `git diff` の unified diff（色なし、外部 diff なし）を、ファイル → hunk → 行にする。
 * 入力はエージェントが書いたコードを含む信用できない文字列なので、出力の大きさに上限を持つ。
 * 上限を超えた分は黙って捨てず、truncated を立てる（件数 added / removed は、省いた行も含めた実数）。
 */

export interface DiffLimits {
  maxFiles: number;
  maxLinesPerFile: number;
  /** 全ファイルの行の文字数の合計 */
  maxTotalChars: number;
  /** 全ファイルで残す行の数（短い行や空行は文字数をほとんど使わないので、文字数の上限だけでは行の数を抑えられない） */
  maxTotalLines: number;
  maxLineChars: number;
}

export const DEFAULT_DIFF_LIMITS: DiffLimits = {
  maxFiles: 500,
  maxLinesPerFile: 2000,
  maxTotalChars: 2_000_000,
  maxTotalLines: 20_000,
  maxLineChars: 2000,
};

export interface ParsedDiff {
  files: DiffFile[];
  truncated: boolean;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const DIFF_START = 'diff --git ';
const NO_NEWLINE = '\\';

const C_ESCAPES: Record<string, number> = {
  n: 0x0a,
  t: 0x09,
  r: 0x0d,
  a: 0x07,
  b: 0x08,
  f: 0x0c,
  v: 0x0b,
  '"': 0x22,
  '\\': 0x5c,
};

/** git が引用した名前（先頭の " から最後の " まで）を戻す。8 進のエスケープは UTF-8 のバイト列 */
function unquoteC(quoted: string): { value: string; end: number } {
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  let i = 1;
  while (i < quoted.length && quoted[i] !== '"') {
    const ch = quoted[i]!;
    if (ch !== '\\') {
      const cp = quoted.codePointAt(i)!;
      bytes.push(...encoder.encode(String.fromCodePoint(cp)));
      i += cp > 0xffff ? 2 : 1;
      continue;
    }
    const next = quoted[i + 1] ?? '';
    const octal = /^[0-7]{1,3}/.exec(quoted.slice(i + 1, i + 4))?.[0];
    if (octal) {
      bytes.push(parseInt(octal, 8) & 0xff);
      i += 1 + octal.length;
    } else {
      bytes.push(C_ESCAPES[next] ?? next.charCodeAt(0));
      i += 2;
    }
  }
  return {
    value: new TextDecoder().decode(Uint8Array.from(bytes)),
    end: i + 1,
  };
}

const unprefix = (p: string) => p.replace(/^[ab]\//, '');

/** `rename from` などの名前。引用されていればそれを戻す */
const bareName = (s: string) => (s.startsWith('"') ? unquoteC(s).value : s);

/** `--- a/x` / `+++ b/x`。/dev/null は null。空白を含む名前の後ろに git が付ける tab は外す */
function headerName(s: string): string | null {
  const name = s.startsWith('"') ? unquoteC(s).value : s.replace(/\t.*$/, '');
  return name === '/dev/null' ? null : unprefix(name);
}

/** `diff --git a/<old> b/<new>` の 2 つの名前。空白を含む名前は曖昧なので、同じ名前の場合の長さから決める */
function gitHeaderPaths(rest: string): { old: string; new: string } {
  if (rest.startsWith('"')) {
    const first = unquoteC(rest);
    const tail = rest.slice(first.end).replace(/^ /, '');
    const second = tail.startsWith('"') ? unquoteC(tail).value : tail;
    return { old: unprefix(first.value), new: unprefix(second) };
  }
  const p = (rest.length - 5) / 2;
  if (
    Number.isInteger(p) &&
    p > 0 &&
    rest.startsWith('a/') &&
    rest.slice(2 + p, 5 + p) === ' b/' &&
    rest.slice(2, 2 + p) === rest.slice(5 + p)
  ) {
    const same = rest.slice(2, 2 + p);
    return { old: same, new: same };
  }
  const at = rest.indexOf(' b/');
  if (at > 0)
    return { old: unprefix(rest.slice(0, at)), new: rest.slice(at + 3) };
  return { old: rest, new: rest };
}

interface Draft {
  oldPath: string | null;
  newPath: string | null;
  status: DiffFileStatus;
  binary: boolean;
  added: number;
  removed: number;
  hunks: DiffHunk[];
  storedLines: number;
  truncated: boolean;
}

/**
 * 種類の変更（ファイル → シンボリックリンクなど）は、git が「削除」と「追加」の 2 つの diff に分けて出す。
 * 同じパスが 2 回出ると、画面の一覧の key とグループの突き合わせが壊れるので、1 つの変更にまとめる。
 * 別に key を足す案もあったが、利用側のすべてが「パスは 1 つ」を前提にしているので、パーサーで揃える方が小さい
 */
const mergeTypeChange = (prev: DiffFile, next: DiffFile): DiffFile => ({
  oldPath: prev.path,
  newPath: prev.path,
  path: prev.path,
  status: 'modified',
  binary: prev.binary || next.binary,
  added: prev.added + next.added,
  removed: prev.removed + next.removed,
  hunks: [...prev.hunks, ...next.hunks],
  truncated: prev.truncated || next.truncated,
});

const isTypeChangePair = (a: DiffFile | undefined, b: DiffFile): boolean =>
  a !== undefined &&
  a.path === b.path &&
  ((a.status === 'deleted' && b.status === 'added') ||
    (a.status === 'added' && b.status === 'deleted'));

const finish = (d: Draft): DiffFile => {
  const oldPath = d.status === 'added' ? null : d.oldPath;
  const newPath = d.status === 'deleted' ? null : d.newPath;
  return {
    oldPath,
    newPath,
    path: newPath ?? oldPath ?? '',
    status: d.status,
    binary: d.binary,
    added: d.added,
    removed: d.removed,
    hunks: d.hunks,
    truncated: d.truncated,
  };
};

export function parseUnifiedDiff(
  text: string,
  limits: Partial<DiffLimits> = {},
): ParsedDiff {
  const lim = { ...DEFAULT_DIFF_LIMITS, ...limits };
  const rows = text.split('\n');
  if (rows.at(-1) === '') rows.pop();

  const files: DiffFile[] = [];
  let truncated = false;
  let totalChars = 0;
  let totalLines = 0;
  // 「ファイル数の上限を超えたので、次の diff --git までは読み飛ばす」とき true
  let skipping = false;
  let cur: Draft | undefined;
  let hunk: DiffHunk | undefined;
  let remOld = 0;
  let remNew = 0;
  let oldNo = 0;
  let newNo = 0;
  let lastLine: DiffLine | undefined;

  const close = () => {
    if (cur) {
      const done = finish(cur);
      const prev = files.at(-1);
      if (isTypeChangePair(prev, done))
        files[files.length - 1] = mergeTypeChange(prev!, done);
      else files.push(done);
    }
    cur = undefined;
    hunk = undefined;
    lastLine = undefined;
  };

  const store = (kind: DiffLine['kind'], body: string) => {
    const d = cur!;
    const oldLine = kind === 'added' ? null : oldNo;
    const newLine = kind === 'removed' ? null : newNo;
    if (kind !== 'added') oldNo++;
    if (kind !== 'removed') newNo++;
    if (kind === 'added') d.added++;
    if (kind === 'removed') d.removed++;
    lastLine = undefined;
    const clipped = body.length > lim.maxLineChars;
    const stored = clipped ? body.slice(0, lim.maxLineChars) : body;
    if (
      d.storedLines >= lim.maxLinesPerFile ||
      totalLines >= lim.maxTotalLines ||
      totalChars + stored.length > lim.maxTotalChars
    ) {
      d.truncated = true;
      truncated = true;
      return;
    }
    if (clipped) {
      d.truncated = true;
      truncated = true;
    }
    const line: DiffLine = {
      kind,
      oldLine,
      newLine,
      text: stored,
      ...(clipped ? { clipped: true } : {}),
    };
    hunk!.lines.push(line);
    lastLine = line;
    d.storedLines++;
    totalChars += stored.length;
    totalLines++;
  };

  for (const raw of rows) {
    if (hunk && (remOld > 0 || remNew > 0)) {
      const c = raw[0];
      if (c === NO_NEWLINE) {
        if (lastLine) lastLine.noNewlineAtEnd = true;
        continue;
      }
      if (c === '+' && remNew > 0) {
        remNew--;
        store('added', raw.slice(1));
        continue;
      }
      if (c === '-' && remOld > 0) {
        remOld--;
        store('removed', raw.slice(1));
        continue;
      }
      if ((c === ' ' || raw === '') && remOld > 0 && remNew > 0) {
        remOld--;
        remNew--;
        store('context', raw.slice(1));
        continue;
      }
      // 個数と合わない行: hunk はここで終わったものとして、見出しの行として読み直す
      remOld = 0;
      remNew = 0;
    }
    if (raw.startsWith(NO_NEWLINE)) {
      if (lastLine) lastLine.noNewlineAtEnd = true;
      continue;
    }
    if (raw.startsWith(DIFF_START)) {
      close();
      skipping = files.length >= lim.maxFiles;
      if (skipping) {
        truncated = true;
        continue;
      }
      const p = gitHeaderPaths(raw.slice(DIFF_START.length));
      cur = {
        oldPath: p.old,
        newPath: p.new,
        status: 'modified',
        binary: false,
        added: 0,
        removed: 0,
        hunks: [],
        storedLines: 0,
        truncated: false,
      };
      continue;
    }
    if (!cur || skipping) continue;
    const h = HUNK_HEADER.exec(raw);
    if (h) {
      const oldCount = h[2] === undefined ? 1 : Number(h[2]);
      const newCount = h[4] === undefined ? 1 : Number(h[4]);
      hunk = {
        header: raw,
        oldStart: Number(h[1]),
        oldCount,
        newStart: Number(h[3]),
        newCount,
        lines: [],
      };
      cur.hunks.push(hunk);
      remOld = oldCount;
      remNew = newCount;
      oldNo = hunk.oldStart;
      newNo = hunk.newStart;
      lastLine = undefined;
      continue;
    }
    if (hunk) continue;
    if (raw.startsWith('new file mode')) cur.status = 'added';
    else if (raw.startsWith('deleted file mode')) cur.status = 'deleted';
    else if (raw.startsWith('rename from ')) {
      cur.status = 'renamed';
      cur.oldPath = bareName(raw.slice('rename from '.length));
    } else if (raw.startsWith('rename to ')) {
      cur.status = 'renamed';
      cur.newPath = bareName(raw.slice('rename to '.length));
    } else if (raw.startsWith('Binary files ') || raw === 'GIT binary patch')
      cur.binary = true;
    else if (raw.startsWith('--- ')) cur.oldPath = headerName(raw.slice(4));
    else if (raw.startsWith('+++ ')) cur.newPath = headerName(raw.slice(4));
  }
  close();
  return { files: files.filter((f) => f.path !== ''), truncated };
}
