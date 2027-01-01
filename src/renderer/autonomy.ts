import { PERMISSION_REASONS, type PermissionReason } from '../shared/ask-group';
import { KIND_WORDS } from '../shared/blocked';
import { STAGE_LABEL, type Autonomy } from '../shared/types';

/** 任せ方（autonomy）の画面での言い方。英語のモード名は出さない */

export const AUTONOMY_OPTIONS: {
  value: Autonomy;
  label: string;
  /** 選んだときに添える注意 */
  caveat?: string;
}[] = [
  {
    value: 'assist',
    label: 'ブランチの中の作業まで任せる（PR は出さない）',
  },
  {
    value: 'supervised',
    label: 'PR を出すまで任せる（マージの前に聞く）',
  },
  {
    value: 'dark',
    label: 'マージまで任せる（人が見るべきと判断したときだけ聞く）',
    caveat:
      '実験的です。分身はあなたの GitHub アカウントで動くので、マージを止める仕組みは完全ではありません。別の GitHub アカウントとブランチの保護ができるまでは、試すだけにしてください',
  },
];

const REPORT_ONLY_NOTE = '報告だけの種類なら、報告を Issue にコメントします。';

/** 新しい課題の Issue を作ったあとに何が起きるか */
export function afterCreateNote(autonomy: Autonomy): string {
  switch (autonomy) {
    case 'assist':
      return `分身がすぐ着手し、ブランチの中の作業まで進めます。PR は出さず、マージもしません。${REPORT_ONLY_NOTE}`;
    case 'supervised':
      return `分身がすぐ着手し、PR を出し、マージの前にあなたに聞きます。${REPORT_ONLY_NOTE}`;
    case 'dark':
      return `分身がすぐ着手し、マージまで進めます。人が見るべきと判断したときだけ、あなたに聞きます。${REPORT_ONLY_NOTE}`;
  }
}

const station = (s: keyof typeof STAGE_LABEL): string =>
  `「${STAGE_LABEL[s]}」`;

const CONFLICT =
  'PR がベースブランチとコンフリクトしたら、分身が聞かずに直します（ベースブランチの状態ごとに 1 回、1 つの PR で最大 3 回まで）。それでも直らなければ聞きます。';

/**
 * 選んだ任せ方が、手順の段階のどこまでを聞かずに進めるか。マージの判断は共有の終わりに、手順に実装があるときだけ動く
 * （landing の `confirmed || (!humanNeeded && (dark || 「マージする」の持ち越し))`。docs/spec.md 7.4、7.7）
 */
export function autonomyMeaning(autonomy: Autonomy): {
  summary: string;
  heading?: string;
  details: string[];
} {
  switch (autonomy) {
    case 'assist':
      return {
        summary: `${station('implementation')}の変更はブランチの中に作るだけで、PR は出さず、マージもしません。分身が PR を出そうとしたら止めて、あなたに聞きます。`,
        details: [],
      };
    case 'supervised':
      return {
        summary: `${station('implementation')}の変更を PR にして出すところまで、聞かずに進めます。${station('report')}の終わりに、PR ごとにマージするかをあなたに聞きます。`,
        heading: '詳しい条件（もう一度聞かずにマージする場合）',
        details: [
          CONFLICT,
          'アプリで「マージする」と答えたあとに分身が自分でコンフリクトを直した PR は、次の条件がすべてそろえば、もう一度は聞かずにマージします。1 つでも外れたら聞きます。',
          'あなたがそれ以上何も書かず、AI レビュアーが人の確認は不要と承認していること。変更の大きさが基準内で、チェックと確認が通り、最初のコンフリクトから 72 時間以内で、直しが 3 回までであること。',
        ],
      };
    case 'dark':
      return {
        summary: `${station('report')}の最後のマージまで、聞かずに進めます。AI レビュアーが人の確認を求めたときや、安全を確かめられないときは、マージせずに聞きます。`,
        heading: '詳しい条件',
        details: [
          '変更が WORKFLOW.md の merge の基準（行数、ファイル数、守るパス）を超えたとき、確かめる手段が無いとき、チェックの失敗があるときは、マージせずに聞きます。',
          CONFLICT,
        ],
      };
  }
}

// PR を出す前に聞くかは任せ方で変わる（assist だけ）ので、一覧には入れない（assist の文が言う）。
// merge_to_base は、ベースブランチへの push と、エージェントが自分で PR をマージする操作（gh pr merge、gh api …/merge）の両方を止める
const STOPPED_LABEL: Partial<Record<PermissionReason, string>> = {
  merge_to_base: 'ベースブランチへの push と、分身自身による PR のマージ',
};

export const STOPPED_HEADING = '分身が止めて、あなたに聞く操作';

/** 止める操作が、コマンドの名前や形で見分けているだけであること（ガードの冒頭の断り書きと同じ） */
export const STOPPED_NOTE =
  'よくあるコマンドの形で見分けて止めます。これで全部を防げるわけではありません。';

export const NOT_ASKED_HERE = 'このリポジトリでは聞きません';

/** ガードが止めて本人に聞く種類（PERMISSION_REASONS）から作る。どの種類を実際に止めるかは、リポジトリの WORKFLOW.md（escalation.always）で変わる */
export const STOPPED_OPERATIONS: { reason: PermissionReason; label: string }[] =
  PERMISSION_REASONS.filter((r) => r !== 'open_pr').map((reason) => ({
    reason,
    label: STOPPED_LABEL[reason] ?? (KIND_WORDS[reason] as string),
  }));
