import type { PullRequest } from '../shared/types';
import { commentBody } from './body-view';
import { EXPLAIN_CAVEAT } from '../shared/escalation';
import type { OperationSummary, RecordedOperation } from '../shared/operations';
import type { PermitOffer } from '../shared/permit';
import { escapeForDisplay } from '../shared/printable';
import { el } from './dom';
import {
  blockedSentence,
  explanationRows,
  isPermitOption,
  isOpenableUrl,
  lookAtTitle,
  perspectiveRows,
  type Escalation,
} from './escalation-view';

/** 相談の中身の部品（分身の説明、操作の全文、許可の選択肢の裏付け、見てほしいもの）。ホームとチケットの相談の表示（consult-view.ts）が使う */

/**
 * 分身の説明: 操作ごとに、目的（したかったこと）と、無しで進めると何が起きるか（代わりにしたことは、報告があるときだけ）。
 * 質問のすぐ下、一般的な背景より先に出す。先に許可を求めた相談は、見出しが操作の種類と送り先を言っているので、1 文の言い直し（action）は出さない
 */
export function explanationBlock(
  items: NonNullable<Escalation['explanations']>,
  showAction = true,
): HTMLElement {
  return el(
    'section',
    { class: 'answer-section answer-explain' },
    ...items.map((x) =>
      el(
        'div',
        { class: 'answer-explain-item' },
        showAction ? el('p', {}, x.action) : null,
        el('ul', {}, ...explanationRows(x).map((r) => el('li', {}, r))),
      ),
    ),
    items.some((x) => !x.note)
      ? el('p', { class: 'muted' }, EXPLAIN_CAVEAT)
      : null,
  );
}

/** 事前の検討（3 つの視点）。長いので、閉じたまま出す。検討していない相談では出さない */
export function perspectivesBlock(e: Escalation): HTMLElement | null {
  const rows = perspectiveRows(e);
  if (!rows.length) return null;
  return el(
    'details',
    { class: 'cv-perspectives' },
    el('summary', {}, '事前の検討'),
    el('ul', { class: 'cv-text' }, ...rows.map((r) => el('li', {}, r))),
  );
}

/** 操作の全文を出す節の種類。requested: 分身が先に許可を求めた、skipped: 上限のため聞かなかった依頼、denied: ガードが止めた */
export type OperationMode = 'requested' | 'skipped' | 'denied';

/** 確認の印から、操作の節の種類を決める */
export const operationMode = (
  attrs: Record<string, string> | undefined,
): OperationMode =>
  attrs?.requested === '1'
    ? 'requested'
    : attrs?.skipped === '1'
      ? 'skipped'
      : 'denied';

/** コマンドの全文が公開コメントに無いとき、全文を出せない理由 */
export const OPERATION_UNAVAILABLE =
  'この操作の全文は、この Mac では確認できません（別の Mac で出した相談か、古い記録です）。許可は出せません。';

const shortSha = (sha: string) => `${sha.slice(0, 12)}…`;

/** 公開コメントの控え（道具、宛先、入力の長さと SHA-256）の 1 行。全文が出せないときに、せめて何の依頼かを伝える */
const summaryLine = (o: OperationSummary) =>
  `操作 ${o.n}: ${o.tool}、宛先 ${o.hosts.join('、') || 'なし'}${o.length !== undefined && o.sha256 ? `、入力 ${o.length} 文字、SHA-256 ${shortSha(o.sha256)}` : ''}`;

/**
 * 操作の全文。折りたたまず、切らず、選択肢のすぐ上に出す（本人が全文を見て決める）。分身が実行するのは、許可を出したときは、
 * ここに出した呼び出しそのままの 1 回だけ。値はコアの記録から来る（確認のコメントの文面ではない。コメントにはコマンドの文字が無い）。
 * 記録の全文が無いとき: 古いコメントなら、コメントに書かれているコマンドを折りたたんで出す。いまの形のコメントなら、出せないと言う
 */
export function operationBlock(src: {
  permit?: PermitOffer;
  operations?: RecordedOperation[];
  blocked?: Escalation['blocked'];
  kind: string | undefined;
  mode: OperationMode;
}): HTMLElement | null {
  const { permit, operations, blocked, kind, mode } = src;
  const calls = permit?.calls ?? operations;
  const label =
    mode === 'skipped'
      ? '聞かなかった依頼'
      : mode === 'requested'
        ? permit
          ? '実行する操作'
          : '依頼された操作'
        : permit
          ? '許可すると、分身が実行する操作'
          : '止めた操作';
  const body: (HTMLElement | null)[] = [];
  if (mode !== 'requested' && blocked)
    body.push(commentBody(blockedSentence(blocked, kind)));
  if (calls?.length) {
    for (const c of calls)
      body.push(
        el(
          'div',
          { class: 'permit-call' },
          calls.length > 1
            ? el(
                'span',
                { class: 'permit-call-label' },
                `操作 ${c.n}: ${c.tool}`,
              )
            : null,
          el('pre', { class: 'permit-raw' }, escapeForDisplay(c.display)),
          // 古い core（再起動前）が返す許可には長さが無い。あるときだけ、公開コメントの控えと見比べる値を出す
          typeof c.length === 'number'
            ? el(
                'p',
                { class: 'muted' },
                `入力 ${c.length} 文字 / SHA-256 ${shortSha(c.sha256)}`,
              )
            : null,
        ),
      );
  } else if (blocked?.operations) {
    body.push(
      el('p', { class: 'muted' }, OPERATION_UNAVAILABLE),
      el(
        'ul',
        { class: 'muted' },
        ...blocked.operations.map((o) => el('li', {}, summaryLine(o))),
      ),
    );
  } else if (blocked) {
    body.push(
      el(
        'details',
        { class: 'blocked-raw' },
        el('summary', {}, '実際のコマンド'),
        el('pre', {}, escapeForDisplay(blocked.command)),
      ),
    );
  } else return null;
  return el(
    'section',
    { class: 'answer-section answer-permit' },
    el('h4', { class: 'answer-label' }, label),
    ...body,
  );
}

/** 許可の選択肢を、記録の裏付けがあるものだけに絞る。文面だけ許可に見える選択肢は出さない（出せなかったことを知らせる） */
export function offeredOptions(
  options: Escalation['options'],
  permit: PermitOffer | undefined,
  escalationId: number | undefined,
): { options: Escalation['options']; hidden: boolean } {
  const backed = (o: Escalation['options'][number]) =>
    !isPermitOption(o) ||
    (permit !== undefined &&
      permit.commentId === escalationId &&
      permit.option === o.number);
  const shown = options.filter(backed);
  return { options: shown, hidden: shown.length !== options.length };
}

export const PERMIT_UNAVAILABLE =
  '「許可する」は、この環境では出せません（古い確認か、別の Mac で出した確認です）。';

export function lookAtList(
  items: Escalation['lookAt'],
  prs: PullRequest[],
): HTMLElement {
  return el(
    'ul',
    { class: 'answer-links' },
    ...items.map((l) =>
      el(
        'li',
        {},
        isOpenableUrl(l.url)
          ? el(
              'a',
              {
                href: '#',
                onclick: (e: Event) => {
                  e.preventDefault();
                  void window.twin.openGitHub(l.url);
                },
              },
              lookAtTitle(l, prs),
            )
          : el('span', {}, `${lookAtTitle(l, prs)}（${l.url}）`),
      ),
    ),
  );
}
