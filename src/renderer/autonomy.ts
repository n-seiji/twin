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
    label: 'ブランチの中の作業まで任せる（PR を出す前に聞く）',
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

const INVESTIGATION_NOTE = '調査なら、報告を Issue にコメントします。';

/** 新しい課題の Issue を作ったあとに何が起きるか */
export function afterCreateNote(autonomy: Autonomy): string {
  switch (autonomy) {
    case 'assist':
      return `分身がすぐ着手し、ブランチの中の作業まで進めて、PR を出す前にあなたに聞きます。${INVESTIGATION_NOTE}`;
    case 'supervised':
      return `分身がすぐ着手し、PR を出し、マージの前にあなたに聞きます。${INVESTIGATION_NOTE}`;
    case 'dark':
      return `分身がすぐ着手し、マージまで進めます。人が見るべきと判断したときだけ、あなたに聞きます。${INVESTIGATION_NOTE}`;
  }
}

const station = (s: keyof typeof STAGE_LABEL): string =>
  `「${STAGE_LABEL[s]}」`;

/**
 * 選んだ任せ方が、手順の駅のどこまでを聞かずに進めるか。マージの判断は共有の終わりに、手順に実装があるときだけ動く
 * （landing の `confirmed || (autonomy === 'dark' && !humanNeeded)`。docs/spec.md 7.4、7.7）
 */
export function autonomyMeaning(autonomy: Autonomy): string {
  const work = `${station('implementation')}の変更はブランチの中に作ります。`;
  switch (autonomy) {
    case 'assist':
      return `${work}PR を出す前と、${station('report')}の終わりのマージの前に、あなたに聞きます。`;
    case 'supervised':
      return `${station('implementation')}の変更を PR にして出すところまで、聞かずに進めます。${station('report')}の終わりで、マージするかを毎回あなたに聞きます。`;
    case 'dark':
      return `${station('report')}の終わりのマージまで、聞かずに進めます。AI レビュアーが人の確認を求めたとき、変更が WORKFLOW.md の merge の基準（行数、ファイル数、守るパス）を超えたとき、確かめる手段が無いときは、マージの前に聞きます。`;
  }
}

// PR を出す前に聞くかは任せ方で変わる（assist だけ）ので、「どの任せ方でも」の一覧には入れない。
// ベースブランチへの操作は、分身の本体が行うマージ（dark では聞かずに進めうる）ではなく、エージェントが直接行うもの
const ALWAYS_ASK_LABEL: Partial<Record<PermissionReason, string>> = {
  merge_to_base: 'ベースブランチへの直接の push',
};

/** どの任せ方でも、止まって本人に聞く操作。ガードが止める種類（PERMISSION_REASONS）から作る */
export const ALWAYS_ASK: { reason: PermissionReason; label: string }[] =
  PERMISSION_REASONS.filter((r) => r !== 'open_pr').map((reason) => ({
    reason,
    label: ALWAYS_ASK_LABEL[reason] ?? (KIND_WORDS[reason] as string),
  }));
