import type { Ticket } from './types';

/**
 * 答えを投稿済みで、実行がまだ読んでいない相談か。いまの相談のコメント id（escalationId）が分かるときは、答えた相談と同じ場合だけ。
 * 違えば、別の Mac や手で付けた返答待ちで出た、まだ答えていない相談なので、答え済みにしない。
 * 分からないとき（一覧だけで、相談のコメントをまだ読んでいない）は、id があれば答え済みとみなす
 */
export const answeredFor = (
  t: Pick<Ticket, 'needsHuman' | 'answeredConsultation'>,
  escalationId?: number,
): boolean =>
  t.needsHuman &&
  t.answeredConsultation !== undefined &&
  (escalationId === undefined || escalationId === t.answeredConsultation);
