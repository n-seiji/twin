/**
 * 「PR を見る」画面のための、チケットの変更の構造化データ。
 *
 * 差分の中身（パス、行の文字列）は、エージェントが書いたコードそのままの信用できない文字列。
 * renderer は、必ずテキストとして描画すること（innerHTML、マークダウン、リンク化に渡さない）。
 */

export type DiffLineKind = 'added' | 'removed' | 'context';

export interface DiffLine {
  kind: DiffLineKind;
  /** 変更前の行番号。追加された行は null */
  oldLine: number | null;
  /** 変更後の行番号。削除された行は null */
  newLine: number | null;
  /** 先頭の 1 文字（+ - 空白）を除いた行の中身。長すぎる行は切り詰めてある（その行の clipped と、ファイルの truncated が true） */
  text: string;
  /** この行は長すぎて、後ろを切り詰めてある（切った位置より後ろは、ここには無い） */
  clipped?: boolean;
  /** この行の末尾に改行が無い（`\ No newline at end of file`） */
  noNewlineAtEnd?: boolean;
}

export interface DiffHunk {
  /** `@@ -a,b +c,d @@ ...` の行そのまま */
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: DiffLine[];
}

export type DiffFileStatus = 'added' | 'deleted' | 'renamed' | 'modified';

export interface DiffFile {
  /** 変更前のパス。追加されたファイルは null */
  oldPath: string | null;
  /** 変更後のパス。削除されたファイルは null */
  newPath: string | null;
  /** 画面に出すパス（newPath、削除なら oldPath）。グループのファイル名もこれで結ぶ */
  path: string;
  status: DiffFileStatus;
  binary: boolean;
  /** 追加・削除された行の実数（hunks の行を切り詰めても、数えた値） */
  added: number;
  removed: number;
  hunks: DiffHunk[];
  /** 行数や長さの上限で、hunks の中身を省いた（added / removed は実数のまま） */
  truncated: boolean;
}

/** 「これらのファイルは、この理由で一緒に変わった」（レビュアーが書いたものを、実際の差分と突き合わせた後） */
export interface ReviewGroup {
  title: string;
  summary: string;
  /** DiffFile.path のどれか。どの変更ファイルも、ちょうど 1 つのグループに入る */
  files: string[];
}

export interface TicketDiff {
  /** 比較の元（ベースブランチとの merge base）と先の名前（表示用） */
  base: string;
  branch: string;
  /** 比較の先（作業ブランチの先頭）のコミット。グループは、このコミットをレビューしたときのものだけ使う */
  head: string;
  files: DiffFile[];
  /**
   * レビュアーが書いたグループ（突き合わせ済み）。レビュー前や、レビューのあとにコミットが増えたときは、
   * 全ファイルが「そのほか」の 1 グループ（空の配列は返さない。画面の形を 1 つにする）
   */
  groups: ReviewGroup[];
  /** 全体の上限で、ファイルや行を省いた */
  truncated: boolean;
}

export type TicketDiffError =
  /** 作業用のコピー（worktree）が無い */
  | { kind: 'no_worktree'; message: string }
  /** ベースブランチからの変更が無い */
  | { kind: 'no_changes'; message: string }
  /** ブランチ名などが安全でない形 */
  | { kind: 'invalid_ref'; message: string }
  /** git の失敗（タイムアウトを含む） */
  | { kind: 'git_failed'; message: string }
  /** git が --attr-source（2.40）を知らない */
  | { kind: 'git_too_old'; message: string };

export type TicketDiffResult =
  | { ok: true; diff: TicketDiff }
  | { ok: false; error: TicketDiffError };
