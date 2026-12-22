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
export const PERMISSION_REASONS = [
  'open_pr',
  'merge_to_base',
  'deploy',
  'payment',
  'data_deletion',
  'external_send',
] as const;
export type PermissionReason = (typeof PERMISSION_REASONS)[number];

/** 読めないもの（相談がまだ読めていない、merge_blocked など）は進められない側に倒す */
export function askGroupOf(reason: string | undefined): AskGroup {
  if (reason && MERGE_REASONS.includes(reason)) return 'merge';
  if (reason && (PERMISSION_REASONS as readonly string[]).includes(reason))
    return 'permission';
  return 'stuck';
}

/**
 * 相談の印の reason ごとに、ホームで 1 つにまとめてよいかを決める。core が相談を出す reason の全部がここにある
 * （orchestrator.ts の escalate と landing.ts が出すもの。test/ask-group.test.ts が、ソースから拾った reason と突き合わせる）。
 * 新しい reason を足したら、ここで「まとめてよい」か「まとめない」かを決めないとテストが落ちる。
 * - bundle: 文面が決まった形（着地の確認）か、ガードが止めた操作の許可。許可は止めた操作が同じものだけ、さらに絞ってまとめる（consultation-queue.ts）
 * - never: 文面をモデルが書く、または 1 件ごとに中身が違う。本人は 1 件ずつ読んで答える
 * ここに無い reason は、まとめない側に倒す
 */
export const REASON_POLICY = {
  merge: 'bundle',
  merge_head: 'bundle',
  open_pr: 'bundle',
  merge_to_base: 'bundle',
  deploy: 'bundle',
  payment: 'bundle',
  data_deletion: 'bundle',
  external_send: 'bundle',
  // 直してほしい点を書いてもらう（おすすめも無い）
  merge_blocked: 'never',
  // 文面をモデルが書く
  agent: 'never',
  low_confidence: 'never',
  wontdo: 'never',
  // 1 件ごとに、止まった理由（指摘、衝突、予算の使い切り方）が違う
  review_gap: 'never',
  review_blocked: 'never',
  reviewer: 'never',
  disagreement: 'never',
  max_turns: 'never',
  no_route: 'never',
  investigation_widen: 'never',
  // 仕様の承認。文面は固定だが、1 件ごとに仕様の中身が違う
  spec_approval: 'never',
  // PR をアプリが作れなかった。1 件ごとに、GitHub のエラーが違う
  pr_failed: 'never',
  // 本人が閉じた PR がある。新しい PR は作らず、再オープンか方針かを本人が決める
  pr_closed: 'never',
  // 分身が許可を求めた回数の上限に達した。1 件ごとに、頼んだ操作が違う
  request_cap: 'never',
} as const satisfies Record<string, 'bundle' | 'never'>;

export const isBundlableReason = (r: string | undefined): boolean =>
  r !== undefined &&
  Object.hasOwn(REASON_POLICY, r) &&
  REASON_POLICY[r as keyof typeof REASON_POLICY] === 'bundle';
