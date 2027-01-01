import type { RunState } from '../shared/types';
import { phaseOf } from './run-state';

/** 「最後に始めた要求の結果だけ使う」ための札。遅れて返ってきた古い結果で、新しい画面を上書きしない */
export function latestWins() {
  let seq = 0;
  return {
    begin: (): number => ++seq,
    /** 飛んでいる要求の結果を、すべて捨てる（画面を離れるとき） */
    cancel: (): void => void ++seq,
    isLatest: (ticket: number): boolean => ticket === seq,
  };
}

/** 実行の状態が変わったとき、選んでいる課題の詳細を描き直すか。その課題の実行段階か最後の結果が変わったときだけ */
export function shouldRedrawDetail(
  selected: string | undefined,
  prev: RunState,
  next: RunState,
): boolean {
  if (!selected) return false;
  return (
    phaseOf(prev, selected) !== phaseOf(next, selected) ||
    prev.last[selected] !== next.last[selected]
  );
}
