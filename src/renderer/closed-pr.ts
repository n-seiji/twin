import { askGroupOf } from '../shared/ask-group';
import type { PullRequest, TicketComment } from '../shared/types';
import { currentEscalation, parseEscalation } from './escalation-view';
import type { ConsultDetail } from './consultation-send';

/**
 * 閉じた PR について、マージしてよいかを聞いている相談の判定。ホームのカード、チケットの面、一覧の副題、
 * ホームの一文、「いまの状況」が、すべてここを使う（画面ごとに判定が違うと、片方だけ嘘になる）。
 * DOM にも通信にも依存しない。PR の状態は、相談を読んだときの詳細（ConsultDetail.pullRequests）にあるものだけを使う
 */

/**
 * 着地の確認が「見てほしいもの」に置く URL は PR の files（または commits）画面で、PR の URL そのものではない。
 * 末尾の画面名と、クエリ・ハッシュを外して突き合わせる（外さないと、本番の確認はどれも一致しない）
 */
const prBase = (url: string): string =>
  url
    .replace(/[?#].*$/, '')
    .replace(/\/(files|commits)(\/.*)?$/, '')
    .replace(/\/$/, '');

/** 確認が指している PR（見てほしいものの URL に合うもの）。合わなければ undefined。「開いている PR が 1 つだけなら」の代わりは使わない */
export function linkedPullRequestOf(
  d: Pick<ConsultDetail, 'parsed' | 'pullRequests'>,
): PullRequest | undefined {
  return d.pullRequests.find((p) =>
    d.parsed.lookAt.some((l) => prBase(l.url) === prBase(p.url)),
  );
}

/**
 * 閉じた PR のマージ確認なら、その PR。次のすべてのときだけ（推測で変えない）:
 * - マージの確認（merge / merge_head）
 * - 確認が指す PR（URL が合うもの）が閉じている。マージ済みは含めない
 * - そのチケットに、開いている PR（下書きを含む）が 1 つも無い。作り直した PR があれば、そちらをマージするか聞く相談のまま
 * 詳細がまだ読めていない、PR を読めていない、どれを指すか分からないときは undefined
 */
export function closedPrOf(
  reason: string | undefined,
  d: Pick<ConsultDetail, 'parsed' | 'pullRequests'> | undefined,
): PullRequest | undefined {
  if (!d || askGroupOf(reason) !== 'merge') return undefined;
  const linked = linkedPullRequestOf(d);
  if (linked?.state !== 'closed') return undefined;
  const open = d.pullRequests.some(
    (p) => p.state === 'open' || p.state === 'draft',
  );
  return open ? undefined : linked;
}

/**
 * 打った文が、選択肢を選ぶだけのものか（番号だけ、または選択肢の文そのもの。先頭の「1.」「1)」と末尾の句点は無視する）。
 * 閉じた PR の相談の選択肢はマージの返答の形のまま残っているので、これは返答として送らない
 */
export function isChoiceText(text: string, optionTexts: string[]): boolean {
  const plain = (s: string) =>
    s
      .normalize('NFKC')
      .trim()
      .replace(/[。.!！]+$/, '');
  const t = plain(text);
  if (/^\d+\s*[.)]?$/.test(t)) return true;
  const body = t.replace(/^\d+\s*[.)]\s*/, '');
  return optionTexts.some((o) => plain(o) === body);
}

/** 一覧の副題と、ホームの一文で言う見出し */
export const closedPrHeadline = (pr: Pick<PullRequest, 'number'>): string =>
  `PR #${pr.number} は閉じられています`;

/** カードの題。聞いていることを、事実の文で言う */
export const closedPrTitle = (pr: Pick<PullRequest, 'number'>): string =>
  `${closedPrHeadline(pr)}。このチケットをどうしますか？`;

/** 「いまの状況」の、聞いていることの文 */
export const CLOSED_PR_ASK =
  'あなたに聞いているのは、閉じた PR のチケットをどうするかです。';

/**
 * 片付ける直前に読み直したチケット（fresh）で、そのまま片付けてよいかを決める。
 * 確認を出してから押すまでに PR が再オープンされたり、Issue が閉じたり、相談が変わったりしていたら、片付けない。
 * 読めなかった（PR が空）ときも、閉じたとは言えないので片付けない
 */
export function tidyCheck(fresh: {
  ticket: { state: 'open' | 'closed' };
  comments: TicketComment[];
  pullRequests: PullRequest[];
}): { ok: true } | { ok: false; reason: string } {
  if (fresh.ticket.state === 'closed')
    return { ok: false, reason: 'もう Issue が閉じています' };
  const escalation = currentEscalation(fresh.comments);
  if (!escalation) return { ok: false, reason: '相談が見つかりません' };
  const still = closedPrOf(escalation.marker?.attrs.reason, {
    parsed: parseEscalation(escalation.body),
    pullRequests: fresh.pullRequests,
  });
  return still
    ? { ok: true }
    : {
        ok: false,
        reason:
          '読み直したら、閉じた PR ではなくなっています（片付けませんでした）',
      };
}
