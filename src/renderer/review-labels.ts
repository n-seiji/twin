import type { ReviewGroup } from '../shared/ticket-diff';

/**
 * 「PR を見る」画面に出す、まとまりの名前と要約（DOM に依存しない）。
 * まとまりの題と要約は、分身（レビューのエージェント）が書いた文で、アプリ自身の文ではない。
 * 同じ見た目で並べると、分身が書いたものがプログラムの案内に見えるので、要約には出どころの名前を付ける。
 * プログラムが作るのは、どのまとまりにも入らなかったファイルの受け皿（「そのほか」）だけ。その文は固定で、分身が書いたものには付けない
 */

/** core/review-groups.ts の受け皿と同じ文面（test が突き合わせる） */
export const OTHER_TITLE = 'そのほか';
export const OTHER_SUMMARY = 'どのまとまりにも入らなかった変更です。';

export const AGENT_SUMMARY_LABEL = '分身のレビューの要約';
export const AGENT_TITLE_NOTE = '（分身が付けた題）';

/**
 * プログラムの受け皿か。受け皿は、いつも最後に置かれる。最後のまとまりで、題と要約が固定の文面と同じときだけ。
 * core が受け皿に印を付けない（変更できる範囲の外）ので、位置と文面で見分ける。受け皿が要らない（全ファイルを分身のまとまりに入れた）とき、
 * 最後のまとまりに題も要約も同じ文面を書かれると、見分けがつかない（見える害は、固定の文に見える 1 文が出るだけで、ファイルの割り当ては同じ）
 */
export function isProgramGroup(
  groups: readonly ReviewGroup[],
  index: number,
): boolean {
  const g = groups[index];
  return (
    g !== undefined &&
    index === groups.length - 1 &&
    g.title === OTHER_TITLE &&
    g.summary === OTHER_SUMMARY
  );
}

/** 一覧に出す題。分身が「そのほか」と付けたものは、プログラムの受け皿と取り違えないよう、そう書く */
export function groupTitle(
  groups: readonly ReviewGroup[],
  index: number,
): string {
  const g = groups[index];
  if (!g) return '';
  return g.title === OTHER_TITLE && !isProgramGroup(groups, index)
    ? `${g.title}${AGENT_TITLE_NOTE}`
    : g.title;
}

/** いまのまとまりの要約の 1 行。分身が書いたものには出どころの名前を付け、プログラムの受け皿は、固定の文だけ */
export function groupSummary(
  groups: readonly ReviewGroup[],
  index: number,
): { label: string | undefined; text: string } {
  const g = groups[index];
  if (!g) return { label: undefined, text: '' };
  return isProgramGroup(groups, index)
    ? { label: undefined, text: OTHER_SUMMARY }
    : { label: AGENT_SUMMARY_LABEL, text: g.summary };
}
