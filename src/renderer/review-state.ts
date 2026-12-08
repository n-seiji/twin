import type { DiffFile, ReviewGroup } from '../shared/ticket-diff';

/** 「PR を見る」画面の、まとまりの移動と見た印、入力の読み取り（DOM に依存しない） */

export interface ReviewPosition {
  current: number;
  seen: ReadonlySet<number>;
}

/** 開くときのまとまり。最初の見ていないもの（全部見ていれば先頭） */
export function firstUnseen(seen: ReadonlySet<number>, total: number): number {
  for (let i = 0; i < total; i++) if (!seen.has(i)) return i;
  return 0;
}

/** 「見た」。付けたら、まだ見ていない次のまとまりへ（無ければその場）。外すときは動かない */
export function toggleSeen(p: ReviewPosition, total: number): ReviewPosition {
  const seen = new Set(p.seen);
  if (seen.delete(p.current)) return { current: p.current, seen };
  seen.add(p.current);
  for (let i = 1; i < total; i++) {
    const j = (p.current + i) % total;
    if (!seen.has(j)) return { current: j, seen };
  }
  return { current: p.current, seen };
}

/** 「次」。印を付けずに 1 つ進む。最後では何もしない */
export const step = (p: ReviewPosition, total: number): ReviewPosition =>
  p.current < total - 1 ? { ...p, current: p.current + 1 } : p;

export function groupStats(
  group: ReviewGroup,
  files: readonly DiffFile[],
): { added: number; removed: number; files: number } {
  const inGroup = files.filter((f) => group.files.includes(f.path));
  return {
    added: inGroup.reduce((n, f) => n + f.added, 0),
    removed: inGroup.reduce((n, f) => n + f.removed, 0),
    files: inGroup.length,
  };
}

/** 声で進めるための、入力の「見た」「次」。それだけのときだけ操作として読む */
export function commandOf(text: string): 'seen' | 'next' | undefined {
  const said = text.trim().replace(/[。.！!]$/, '');
  if (said === '見た' || said === 'みた') return 'seen';
  if (said === '次' || said === '次へ') return 'next';
  return undefined;
}

const PLACE = /([\w./-]+\.[A-Za-z0-9]+)\s*の\s*(\d+)\s*行/;
const halfWidth = (s: string): string =>
  s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

/**
 * 「resume.ts の 42 行目、…」のように言葉で指した場所を、差分から探す。
 * ファイル名が 1 つのファイルにだけ当たり、その行が差分にある（変更後の行番号）ときだけ。取り違えるより、PR 全体への指摘にする
 */
export function placeFromText(
  files: readonly DiffFile[],
  text: string,
): { path: string; line: number } | undefined {
  const m = PLACE.exec(halfWidth(text));
  if (!m) return undefined;
  const name = m[1]!;
  const line = Number(m[2]);
  const hits = files.filter(
    (f) => f.path === name || f.path.endsWith(`/${name}`),
  );
  if (hits.length !== 1) return undefined;
  const found = hits[0]!.hunks.some((h) =>
    h.lines.some((l) => l.kind !== 'removed' && l.newLine === line),
  );
  return found ? { path: hits[0]!.path, line } : undefined;
}

/**
 * まとまりの分け方の見分け（題とファイルの並び。要約は含めない）。レビューの前は「そのほか」だけ、あとは本来のまとまり、と
 * 同じコミットでも分け方が変わるので、番号で覚えた見た印は、これが同じときだけ使う。短い文字列にするため、ハッシュにする
 */
export function groupsKey(groups: readonly ReviewGroup[]): string {
  let h = 5381;
  for (const ch of groups
    .map((g) => `${g.title}\n${g.files.join('\n')}`)
    .join('\0')) {
    h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  }
  return `${groups.length}:${h.toString(36)}`;
}
