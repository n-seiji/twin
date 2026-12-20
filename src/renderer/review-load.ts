import type { TicketDiff, TicketDiffResult } from '../shared/ticket-diff';
import { escapeHiddenChars } from '../shared/printable';
import { groupsKey } from './review-state';

/** 差分を読んだ結果を、画面がどう扱うか決める（DOM に依存しない） */

export const ERROR_TEXT = {
  no_worktree:
    'この変更の作業用のコピーが、この Mac に見つかりません。分身が作業を進めると、ここで見られるようになります',
  no_changes: 'ベースブランチからの変更がありません',
  invalid_ref:
    'このチケットのブランチ名が安全な形ではないので、差分を出せません',
  git_failed: 'git の実行に失敗したので、差分を出せませんでした',
  git_too_old:
    'この Mac の git が古いため、差分を出せません。twin には git 2.40 以上が要ります',
} as const;

export type Loaded =
  /** 背景の読み直しが失敗した。見ているものは壊さない */
  | { kind: 'keep' }
  | { kind: 'failed'; text: string }
  /** 先頭のコミットも、まとまりの分け方も同じ。何も描き直さない */
  | { kind: 'same' }
  | { kind: 'adopt'; diff: TicketDiff };

export function decideLoad(
  current: TicketDiff | undefined,
  result: TicketDiffResult,
  silent: boolean,
): Loaded {
  if (!result.ok) {
    if (silent && current) return { kind: 'keep' };
    const { kind, message } = result.error;
    return {
      kind: 'failed',
      // git の stderr は、そのまま出さず、隠す・並べ替える文字を見える形にする
      text:
        kind === 'git_failed'
          ? `${ERROR_TEXT.git_failed}（${escapeHiddenChars(message)}）`
          : ERROR_TEXT[kind],
    };
  }
  return current &&
    current.head === result.diff.head &&
    groupsKey(current.groups) === groupsKey(result.diff.groups)
    ? { kind: 'same' }
    : { kind: 'adopt', diff: result.diff };
}
