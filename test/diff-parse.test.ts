import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff } from '../src/core/diff-parse';

const diff = (...lines: string[]) => lines.join('\n') + '\n';

describe('parseUnifiedDiff', () => {
  it('空の差分は、ファイル無しで切り詰めもない', () => {
    expect(parseUnifiedDiff('')).toEqual({ files: [], truncated: false });
  });

  it('変更されたファイルを hunk と行（種類、新旧の行番号）に分ける', () => {
    const r = parseUnifiedDiff(
      diff(
        'diff --git a/src/a.ts b/src/a.ts',
        'index 111..222 100644',
        '--- a/src/a.ts',
        '+++ b/src/a.ts',
        '@@ -1,3 +1,3 @@ function f() {',
        ' keep',
        '-old',
        '+new',
        ' tail',
      ),
    );
    expect(r.files).toHaveLength(1);
    const f = r.files[0]!;
    expect(f).toMatchObject({
      oldPath: 'src/a.ts',
      newPath: 'src/a.ts',
      path: 'src/a.ts',
      status: 'modified',
      binary: false,
      added: 1,
      removed: 1,
      truncated: false,
    });
    expect(f.hunks[0]).toMatchObject({
      header: '@@ -1,3 +1,3 @@ function f() {',
      oldStart: 1,
      oldCount: 3,
      newStart: 1,
      newCount: 3,
    });
    expect(f.hunks[0]!.lines).toEqual([
      { kind: 'context', oldLine: 1, newLine: 1, text: 'keep' },
      { kind: 'removed', oldLine: 2, newLine: null, text: 'old' },
      { kind: 'added', oldLine: null, newLine: 2, text: 'new' },
      { kind: 'context', oldLine: 3, newLine: 3, text: 'tail' },
    ]);
  });

  it('hunk の個数の省略（@@ -1 +1 @@）を 1 行として読む', () => {
    const r = parseUnifiedDiff(
      diff(
        'diff --git a/x b/x',
        '--- a/x',
        '+++ b/x',
        '@@ -5 +5 @@',
        '-a',
        '+b',
      ),
    );
    expect(r.files[0]!.hunks[0]).toMatchObject({ oldCount: 1, newCount: 1 });
    expect(
      r.files[0]!.hunks[0]!.lines.map((l) => l.oldLine ?? l.newLine),
    ).toEqual([5, 5]);
  });

  it('新規ファイルと削除されたファイル', () => {
    const r = parseUnifiedDiff(
      diff(
        'diff --git a/new.txt b/new.txt',
        'new file mode 100644',
        'index 0000000..111',
        '--- /dev/null',
        '+++ b/new.txt',
        '@@ -0,0 +1,2 @@',
        '+one',
        '+two',
        'diff --git a/gone.txt b/gone.txt',
        'deleted file mode 100644',
        'index 111..0000000',
        '--- a/gone.txt',
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        '-bye',
      ),
    );
    expect(r.files[0]).toMatchObject({
      status: 'added',
      oldPath: null,
      newPath: 'new.txt',
      path: 'new.txt',
      added: 2,
      removed: 0,
    });
    expect(r.files[0]!.hunks[0]!.lines[1]).toEqual({
      kind: 'added',
      oldLine: null,
      newLine: 2,
      text: 'two',
    });
    expect(r.files[1]).toMatchObject({
      status: 'deleted',
      oldPath: 'gone.txt',
      newPath: null,
      path: 'gone.txt',
      removed: 1,
    });
  });

  it('名前の変更（中身が同じ）は hunk なしで、旧新のパスを持つ', () => {
    const r = parseUnifiedDiff(
      diff(
        'diff --git a/old name.txt b/new name.txt',
        'similarity index 100%',
        'rename from old name.txt',
        'rename to new name.txt',
      ),
    );
    expect(r.files[0]).toMatchObject({
      status: 'renamed',
      oldPath: 'old name.txt',
      newPath: 'new name.txt',
      path: 'new name.txt',
      hunks: [],
    });
  });

  it('名前の変更と中身の変更が一緒でも読める', () => {
    const r = parseUnifiedDiff(
      diff(
        'diff --git a/a.ts b/b.ts',
        'similarity index 80%',
        'rename from a.ts',
        'rename to b.ts',
        'index 111..222 100644',
        '--- a/a.ts',
        '+++ b/b.ts',
        '@@ -1 +1 @@',
        '-x',
        '+y',
      ),
    );
    expect(r.files[0]).toMatchObject({
      status: 'renamed',
      oldPath: 'a.ts',
      newPath: 'b.ts',
      added: 1,
      removed: 1,
    });
  });

  it('バイナリファイルは行を持たず、binary が true', () => {
    const r = parseUnifiedDiff(
      diff(
        'diff --git a/img.png b/img.png',
        'index 111..222 100644',
        'Binary files a/img.png and b/img.png differ',
        'diff --git a/n.bin b/n.bin',
        'new file mode 100644',
        'index 0000000..222',
        'Binary files /dev/null and b/n.bin differ',
      ),
    );
    expect(r.files[0]).toMatchObject({
      path: 'img.png',
      binary: true,
      hunks: [],
      status: 'modified',
    });
    expect(r.files[1]).toMatchObject({
      path: 'n.bin',
      binary: true,
      status: 'added',
    });
  });

  it('`\\ No newline at end of file` は直前の行の印にする（行にしない）', () => {
    const r = parseUnifiedDiff(
      diff(
        'diff --git a/f b/f',
        '--- a/f',
        '+++ b/f',
        '@@ -1 +1 @@',
        '-a',
        '\\ No newline at end of file',
        '+b',
        '\\ No newline at end of file',
      ),
    );
    const lines = r.files[0]!.hunks[0]!.lines;
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ kind: 'removed', noNewlineAtEnd: true });
    expect(lines[1]).toMatchObject({ kind: 'added', noNewlineAtEnd: true });
  });

  it('スペースや日本語を含むファイル名（引用なし、タブ付きの ---/+++）', () => {
    const r = parseUnifiedDiff(
      diff(
        'diff --git a/docs/日本語 の ファイル.md b/docs/日本語 の ファイル.md',
        'index 111..222 100644',
        '--- a/docs/日本語 の ファイル.md\t',
        '+++ b/docs/日本語 の ファイル.md\t',
        '@@ -1 +1 @@',
        '-a',
        '+b',
      ),
    );
    expect(r.files[0]).toMatchObject({
      oldPath: 'docs/日本語 の ファイル.md',
      newPath: 'docs/日本語 の ファイル.md',
    });
  });

  it('git が引用した名前（8 進のエスケープ、\\" と \\t）を戻す', () => {
    const r = parseUnifiedDiff(
      diff(
        'diff --git "a/caf\\303\\251 \\"q\\".txt" "b/caf\\303\\251 \\"q\\".txt"',
        'new file mode 100644',
        'index 0000000..111',
        '--- /dev/null',
        '+++ "b/caf\\303\\251 \\"q\\".txt"',
        '@@ -0,0 +1 @@',
        '+x',
        'diff --git "a/tab\\there" "b/tab\\there"',
        'index 111..222 100644',
        'Binary files "a/tab\\there" and "b/tab\\there" differ',
      ),
    );
    expect(r.files[0]!.path).toBe('café "q".txt');
    expect(r.files[1]!.path).toBe('tab\there');
    expect(r.files[1]!.binary).toBe(true);
  });

  it('引用された名前の rename を、rename from/to から読む', () => {
    const r = parseUnifiedDiff(
      diff(
        'diff --git "a/\\346\\227\\245.txt" "b/\\346\\234\\254.txt"',
        'similarity index 100%',
        'rename from "\\346\\227\\245.txt"',
        'rename to "\\346\\234\\254.txt"',
      ),
    );
    expect(r.files[0]).toMatchObject({ oldPath: '日.txt', newPath: '本.txt' });
  });

  it('hunk の中の「--- 」「+++ 」で始まる行は、ファイルの見出しではなく本文', () => {
    const r = parseUnifiedDiff(
      diff(
        'diff --git a/m.md b/m.md',
        '--- a/m.md',
        '+++ b/m.md',
        '@@ -1,2 +1,2 @@',
        '--- removed line that starts with dashes',
        '+++ added line that starts with pluses',
        ' ctx',
        'diff --git a/next b/next',
        '--- a/next',
        '+++ b/next',
        '@@ -1 +1 @@',
        '-1',
        '+2',
      ),
    );
    expect(r.files).toHaveLength(2);
    const lines = r.files[0]!.hunks[0]!.lines;
    expect(lines[0]).toMatchObject({
      kind: 'removed',
      text: '-- removed line that starts with dashes',
    });
    expect(lines[1]).toMatchObject({
      kind: 'added',
      text: '++ added line that starts with pluses',
    });
    expect(r.files[0]).toMatchObject({ added: 1, removed: 1 });
    expect(r.files[1]!.path).toBe('next');
  });

  it('hunk の中の "diff --git" で始まる本文も、個数が尽きるまでは本文', () => {
    const r = parseUnifiedDiff(
      diff(
        'diff --git a/p.patch b/p.patch',
        '--- a/p.patch',
        '+++ b/p.patch',
        '@@ -0,0 +1,2 @@',
        '+diff --git a/x b/x',
        '+@@ -1 +1 @@',
      ),
    );
    expect(r.files).toHaveLength(1);
    expect(r.files[0]!.added).toBe(2);
  });

  it('1 ファイルに複数の hunk と、CRLF の行', () => {
    const r = parseUnifiedDiff(
      'diff --git a/w b/w\n--- a/w\n+++ b/w\n@@ -1 +1 @@\n-a\r\n+b\r\n@@ -10 +10 @@\n-c\n+d\n',
    );
    expect(r.files[0]!.hunks).toHaveLength(2);
    expect(r.files[0]!.hunks[0]!.lines[0]!.text).toBe('a\r');
    expect(r.files[0]!.hunks[1]!.lines[1]).toMatchObject({ newLine: 10 });
  });

  it('行数の上限を超えたファイルは、行を省いて truncated を立て、件数は実数のまま', () => {
    const body = Array.from({ length: 10 }, (_, i) => `+l${i}`);
    const r = parseUnifiedDiff(
      diff(
        'diff --git a/b b/b',
        '--- a/b',
        '+++ b/b',
        '@@ -0,0 +1,10 @@',
        ...body,
      ),
      { maxLinesPerFile: 4 },
    );
    const f = r.files[0]!;
    expect(f.truncated).toBe(true);
    expect(f.added).toBe(10);
    expect(f.hunks.flatMap((h) => h.lines)).toHaveLength(4);
    expect(r.truncated).toBe(true);
  });

  it('全体の大きさの上限を超えたら、以降のファイルは行を省くが、一覧には残す', () => {
    const file = (n: string) => [
      `diff --git a/${n} b/${n}`,
      `--- a/${n}`,
      `+++ b/${n}`,
      '@@ -0,0 +1,2 @@',
      '+aaaaaaaaaa',
      '+bbbbbbbbbb',
    ];
    const r = parseUnifiedDiff(diff(...file('1'), ...file('2'), ...file('3')), {
      maxTotalChars: 20,
    });
    expect(r.files.map((f) => f.path)).toEqual(['1', '2', '3']);
    expect(r.files[0]!.truncated).toBe(false);
    expect(r.files[1]!.truncated).toBe(true);
    expect(r.files[2]!.hunks.flatMap((h) => h.lines)).toHaveLength(0);
    expect(r.files[2]).toMatchObject({ added: 2, truncated: true });
    expect(r.truncated).toBe(true);
  });

  it('全体の行数の上限（短い行や空行でも効く）を超えたら、以降の行を省く', () => {
    const file = (n: string) => [
      `diff --git a/${n} b/${n}`,
      `--- a/${n}`,
      `+++ b/${n}`,
      '@@ -0,0 +1,3 @@',
      '+',
      '+',
      '+',
    ];
    const r = parseUnifiedDiff(diff(...file('1'), ...file('2')), {
      maxTotalLines: 4,
    });
    expect(
      r.files.flatMap((f) => f.hunks.flatMap((h) => h.lines)),
    ).toHaveLength(4);
    expect(r.files[1]).toMatchObject({ added: 3, truncated: true });
    expect(r.truncated).toBe(true);
  });

  it('ファイル数の上限を超えたら、超えた分は一覧に入れず truncated', () => {
    const file = (n: string) => [
      `diff --git a/${n} b/${n}`,
      'Binary files a/x and b/x differ',
    ];
    const r = parseUnifiedDiff(diff(...file('1'), ...file('2'), ...file('3')), {
      maxFiles: 2,
    });
    expect(r.files).toHaveLength(2);
    expect(r.truncated).toBe(true);
  });

  it('長すぎる 1 行は切り詰め、ファイルに truncated を立てる', () => {
    const r = parseUnifiedDiff(
      diff(
        'diff --git a/m b/m',
        '--- a/m',
        '+++ b/m',
        '@@ -0,0 +1 @@',
        `+${'x'.repeat(50)}`,
      ),
      { maxLineChars: 10 },
    );
    expect(r.files[0]!.hunks[0]!.lines[0]!.text).toHaveLength(10);
    expect(r.files[0]!.truncated).toBe(true);
  });

  it('切り詰めた行には、その行に clipped の印を付ける（切っていない行には付けない）', () => {
    const r = parseUnifiedDiff(
      diff(
        'diff --git a/m b/m',
        '--- a/m',
        '+++ b/m',
        '@@ -0,0 +1,2 @@',
        `+${'x'.repeat(50)}`,
        '+short',
      ),
      { maxLineChars: 10 },
    );
    const [long, short] = r.files[0]!.hunks[0]!.lines;
    expect(long).toMatchObject({ clipped: true });
    expect(short).not.toHaveProperty('clipped');
  });

  it('mode だけの変更は、hunk なしの modified', () => {
    const r = parseUnifiedDiff(
      diff('diff --git a/s.sh b/s.sh', 'old mode 100644', 'new mode 100755'),
    );
    expect(r.files[0]).toMatchObject({
      path: 's.sh',
      status: 'modified',
      hunks: [],
    });
  });
});
