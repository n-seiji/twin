import type { Autonomy } from '../shared/types';

/** 任せ方（autonomy）の画面での言い方。英語のモード名は出さない */

export const AUTONOMY_OPTIONS: { value: Autonomy; label: string }[] = [
  {
    value: 'assist',
    label: 'ブランチの中の作業まで任せる（PR を出す前に聞く）',
  },
  {
    value: 'supervised',
    label: '下書きの PR まで任せる（マージは自分でする）',
  },
  { value: 'dark', label: 'マージまで任せる（デプロイは自分でする）' },
];

const INVESTIGATION_NOTE = '調査なら、報告を Issue にコメントします。';

/** 新しい課題の Issue を作ったあとに何が起きるか */
export function afterCreateNote(autonomy: Autonomy): string {
  switch (autonomy) {
    case 'assist':
      return `分身がすぐ着手し、ブランチの中の作業まで進めて、PR を出す前にあなたに聞きます。${INVESTIGATION_NOTE}`;
    case 'supervised':
      return `分身がすぐ着手し、PR は下書きで止まり、マージはあなたがします。${INVESTIGATION_NOTE}`;
    case 'dark':
      return `分身がすぐ着手し、マージまで進めます。デプロイはあなたがします。${INVESTIGATION_NOTE}`;
  }
}
