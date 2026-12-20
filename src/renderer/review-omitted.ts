import type { TicketDiff } from '../shared/ticket-diff';

/**
 * 差分のうち、画面に出せなかったもの（DOM に依存しない）。出せなかった分があるのに「全部見ました」と言わないための数え方。
 * core が省いた行・ファイルは、ファイルの truncated と行の clipped、全体の truncated で分かる。
 * 一覧に入れなかったファイル（ファイル数の上限を超えた分）は数が分からないので、全体の truncated で「以上」と言う
 */

/** 行を切り詰める長さ（core/diff-parse.ts の maxLineChars と同じ。文に出す） */
export const LINE_CLIP_CHARS = 2000;
export const CLIPPED_LINE_TEXT = `この行は ${LINE_CLIP_CHARS} 字で切っています`;

export interface Omitted {
  binaryFiles: number;
  /** 行を省いたファイル（バイナリを除く） */
  cutFiles: number;
  clippedLines: number;
  /** 全体の上限で、数えきれない分がある（ファイルや行の数は、これ以上） */
  more: boolean;
  any: boolean;
}

export function omitted(diff: TicketDiff): Omitted {
  let binaryFiles = 0;
  let cutFiles = 0;
  let clippedLines = 0;
  for (const f of diff.files) {
    if (f.binary) binaryFiles++;
    else if (f.truncated) cutFiles++;
    for (const h of f.hunks)
      for (const l of h.lines) if (l.clipped) clippedLines++;
  }
  return {
    binaryFiles,
    cutFiles,
    clippedLines,
    more: diff.truncated,
    any: diff.truncated || binaryFiles + cutFiles + clippedLines > 0,
  };
}

export interface Totals {
  added: number;
  removed: number;
  files: number;
  /** 数えきれない分があるので、どの数も「以上」 */
  atLeast: boolean;
}

export function totals(diff: TicketDiff): Totals {
  return {
    added: diff.files.reduce((n, f) => n + f.added, 0),
    removed: diff.files.reduce((n, f) => n + f.removed, 0),
    files: diff.files.length,
    atLeast: diff.truncated,
  };
}

/** 数に「以上」を付ける（付けるのは、数えきれない分があるときだけ） */
export const countText = (n: number, unit: string, atLeast: boolean): string =>
  `${n}${unit}${atLeast ? '以上' : ''}`;

/** 全部のまとまりを見たあとの 1 文。出せなかった分があれば、「全部」とは言わず、何が出せなかったかと、全体の見方を言う */
export function allSeenText(o: Omitted, base: string, hasPr: boolean): string {
  if (!o.any) return base;
  const parts = [
    o.binaryFiles ? `バイナリ ${o.binaryFiles} ファイル` : '',
    o.cutFiles ? `途中までのファイル ${o.cutFiles} 個` : '',
    o.clippedLines
      ? `${LINE_CLIP_CHARS} 字で切った行 ${o.clippedLines} 行`
      : '',
  ].filter(Boolean);
  const what = parts.length
    ? `${parts.join('、')}${o.more ? '、ほかにも省いたもの' : ''}`
    : '差分が大きいため省いたもの';
  return `全部のまとまりを見ましたが、すべての変更を表示できてはいません（${what}）。${hasPr ? '全体は GitHub の PR で見られます。' : ''}${base.replace(/^全部のまとまりを見ました。/, '')}`;
}
