import type { Autonomy } from '../shared/types';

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
