import {
  HUMAN_NEEDED_LEAD,
  blockedSentence,
  currentEscalation,
  escalationHeadline,
  parseEscalation,
  type Escalation,
} from '../shared/escalation';
import { isPermitOption } from '../shared/permit';
import { fenced } from '../shared/reply';
import type { PullRequest } from '../shared/types';

export {
  isPermitOption,
  blockedSentence,
  currentEscalation,
  escalationHeadline,
  parseEscalation,
  type Escalation,
};

/** 見てほしいものの表示名。PR の URL なら「#番号 タイトル」にして、何を開くかが分かるようにする */
export function lookAtTitle(
  l: { title: string; url: string },
  prs: Pick<PullRequest, 'number' | 'title' | 'url'>[],
): string {
  const pr = prs.find((p) => p.url === l.url);
  return pr ? `#${pr.number} ${pr.title}` : l.title;
}

/**
 * 投稿済みのマージの相談は、背景に書いた先頭の理由を、見てほしいものにも入れていた。その 1 件を落とす。
 * 背景に題が含まれるかでは見ない（「PR」のような短い題が、関係のない背景に当たって消える）。
 * 落として空になるときは、PR の変更を開く入口として 1 件残す
 */
export function withoutRestated<T extends { title: string }>(
  items: T[],
  background: string,
): T[] {
  if (!background.startsWith(HUMAN_NEEDED_LEAD)) return items;
  const rest = background.slice(HUMAN_NEEDED_LEAD.length);
  const kept = items.filter((l) => !rest.startsWith(l.title));
  if (kept.length || !items.length) return kept;
  return [{ ...items[0]!, title: 'PR の変更' }];
}

/** アプリから開けるのは https://github.com の URL だけ。他は文字として見せる */
export function isOpenableUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'github.com';
  } catch {
    return false;
  }
}

/** 1 件の説明の行（画面とまとめた相談の両方が使う） */
export function explanationRows(
  x: NonNullable<Escalation['explanations']>[number],
): string[] {
  if (x.note) return [`分身の文: ${x.note}`];
  return [
    `したかったこと: ${x.purpose}`,
    // 報告があるときだけ（古いコメントは「なし」と書いてある）
    ...(x.instead ? [`代わりにしたこと: ${x.instead}`] : []),
    ...(x.without ? [`操作なしで進めると: ${x.without}`] : []),
  ];
}

/** 事前の検討（3 つの視点）の行。「役割: 要約」。検討していない相談は空 */
export const perspectiveRows = (
  e: Pick<Escalation, 'perspectives'>,
): string[] => (e.perspectives ?? []).map((p) => `${p.role}: ${p.summary}`);

type Option = Escalation['options'][number];

/** 送る返答。選んだ選択肢の行に、補足と、貼った文字（コードの囲み）を続ける。選んでいなければ、書いた方針だけ */
export function answerText(
  selected: Option | undefined,
  extra: string,
  pasted = '',
): string {
  const note = extra.trim();
  if (!selected) return note;
  // 許可の返答は、選択肢の行だけ（補足も貼った文字も付けない。許可するのは見せた操作だけ）
  if (isPermitOption(selected)) return `${selected.number}. ${selected.text}`;
  const input = selected.needsInput ? pasted.trim() : '';
  const head = `${selected.number}. ${selected.text}`;
  return [note ? `${head}\n${note}` : head, input ? fenced(input) : '']
    .filter(Boolean)
    .join('\n\n');
}

/** generic な問い（「どうしますか？」）。題にしても、何を聞かれているかが分からない */
const GENERIC_QUESTION = /^どう(?:しますか|しましょうか|する(?:か)?)[？?。.]*$/;

/**
 * 相談の題。聞かれていること（質問）が具体的ならその全文、「どうしますか？」だけなら、見出しを使う
 * （見出しは 30 文字で切れていることがあるが、何の相談かは分かる）。どちらも無ければチケットの題
 */
export function consultTitle(
  question: string | undefined,
  headline: string | undefined,
  ticketTitle: string,
): string {
  const q = question?.trim() ?? '';
  return (q && !GENERIC_QUESTION.test(q) ? q : '') || headline || ticketTitle;
}
