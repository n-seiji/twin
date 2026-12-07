/**
 * 相談の印の reason（core が書く）から、本人が何の答えを待っているかを決める。Electron にも core にも依存しない。
 * 画面（ホームの組分け、ここまでの流れ）と core の着地が、同じ分類を使う
 */

/** 着地（core/landing.ts）が本人に聞く reason。merge と merge_head はマージするかを聞き、merge_blocked は止まった理由を聞く */
export const LANDING_REASONS = [
  'merge',
  'merge_head',
  'merge_blocked',
] as const;
export type LandingReason = (typeof LANDING_REASONS)[number];

export const isLandingReason = (r: string | undefined): r is LandingReason =>
  LANDING_REASONS.some((x) => x === r);

/** 本人の答えを待っている相談の種類 */
export type AskGroup = 'merge' | 'permission' | 'stuck';

// マージの選択肢（「マージする」）があるのは merge と merge_head だけ。merge_blocked の選択肢は
// 「直してほしい点を書く」と「マージしないで終える」で、マージは選べないので進められない側に入れる
const MERGE_REASONS: readonly string[] = ['merge', 'merge_head'];
// 許可は guard が止めた操作の種類で、core/guard.ts の EscalationKind と同じ（test/ask-group.test.ts が workflow の既定と突き合わせる）
const PERMISSION_REASONS: readonly string[] = [
  'open_pr',
  'merge_to_base',
  'deploy',
  'payment',
  'data_deletion',
  'external_send',
];

/** 読めないもの（相談がまだ読めていない、merge_blocked など）は進められない側に倒す */
export function askGroupOf(reason: string | undefined): AskGroup {
  if (reason && MERGE_REASONS.includes(reason)) return 'merge';
  if (reason && PERMISSION_REASONS.includes(reason)) return 'permission';
  return 'stuck';
}
