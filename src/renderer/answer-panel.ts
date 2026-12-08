import type {
  OpenPullRequestOffer,
  PullRequest,
  RunState,
  Ticket,
  TicketComment,
} from '../shared/types';
import { PR_EXCERPT_LINES, commentBody, pullRequestCard } from './body-view';
import { EXPLAIN_CAVEAT, recommendWords } from '../shared/escalation';
import type { OperationSummary, RecordedOperation } from '../shared/operations';
import type { PermitOffer } from '../shared/permit';
import { escapeForDisplay } from '../shared/printable';
import { el, errorText } from './dom';
import { openPrButton } from './open-pr-button';
import {
  answerText,
  blockedSentence,
  explanationRows,
  currentEscalation,
  isPermitOption,
  isOpenableUrl,
  lookAtTitle,
  parseEscalation,
  sendBlocker,
  sendFailure,
  submitLabel,
  type Escalation,
} from './escalation-view';
import { stripMarkers } from './run-view';

/** 本人への確認に、アプリの中で答えるパネル。返答は Issue のコメントとして書かれ、続けて実行が始まる */

// 描き直しで消さないよう、書きかけの返答は課題ごとにここへ持つ
const drafts = new Map<string, string>();
// 貼りつけた文字（選択肢が貼る欄を持つとき）。確認のコメントごとに持つ
const pastes = new Map<string, string>();
// 選んだ選択肢の番号。確認のコメントごとに持ち、新しい確認に前の選択を持ち越さない
const choices = new Map<string, { commentId: number; number: number }>();

/** 核が文面の無い確認に付ける、何も言わない問い。選択肢の上に置いても、見れば分かることを言い直すだけなので出さない */
const GENERIC_QUESTION = 'どうしますか？';

const section = (label: string, ...children: (Node | string | null)[]) =>
  el(
    'section',
    { class: 'answer-section' },
    el('h4', { class: 'answer-label' }, label),
    ...children,
  );

/** 選択肢の中身（番号、文、おすすめの印、選ぶとどうなるか）。チケットの画面とホームの相談で同じ見た目にする */
export function optionBody(o: Escalation['options'][number]): HTMLElement {
  return el(
    'span',
    { class: 'option-body' },
    el(
      'span',
      { class: 'option-head' },
      el('span', { class: 'option-no' }, `${o.number}.`),
      el('span', { class: 'option-text' }, o.text),
      o.recommended
        ? el(
            'span',
            { class: 'option-tag' },
            recommendWords(o.recommendedBy).tag,
          )
        : null,
    ),
    o.consequence
      ? el('span', { class: 'option-effect' }, `選ぶと: ${o.consequence}`)
      : null,
    o.needsInput
      ? el('span', { class: 'option-effect' }, `入力が必要: ${o.inputHint}`)
      : null,
  );
}

/** ラジオボタン式の選択肢。矢印キーで動かせて、選んだものは枠と印で分かる */
export function optionCard(
  o: Escalation['options'][number],
  group: string,
  checked: boolean,
  onSelect: () => void,
): HTMLLabelElement {
  const input = el('input', {
    type: 'radio',
    name: group,
    value: String(o.number),
    checked,
    onchange: onSelect,
  });
  return el(
    'label',
    { class: `answer-option${o.recommended ? ' recommended' : ''}` },
    input,
    optionBody(o),
  );
}

/**
 * 本人の答えを送る（Issue のコメントになり、続けて実行が始まる）。チケットの画面とホームの相談が、同じこの 1 つを通る。
 * escalation は、画面が見せた確認。いまの最新でなければ、core が断る
 */
export function submitAnswer(
  t: Ticket,
  escalation: TicketComment | undefined,
  selected: Escalation['options'][number] | undefined,
  extra = '',
  pasted = '',
  /** 許可の中身（コアの記録から読み直したもの）。許可の選択肢を選んだときだけ使う */
  permit?: PermitOffer,
): Promise<RunState> {
  const answer = answerText(selected, extra, pasted);
  const pasteKey = `${t.id}#${escalation?.id ?? ''}`;
  // 許可として送るのは、選択肢の番号だけ。許可の中身は、コアが止めたときに残した記録から作る
  const permitOption =
    selected &&
    isPermitOption(selected) &&
    permit?.option === selected.number &&
    permit.commentId === escalation?.id
      ? selected.number
      : undefined;
  return window.twin
    .answerTicket(t.id, answer, escalation?.id, permitOption)
    .then((s) => {
      drafts.delete(t.id);
      pastes.delete(pasteKey);
      choices.delete(t.id);
      return s;
    });
}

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

function lookAtList(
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

/** 相談の中に出す PR。相談が PR のことなら、ここだけ見れば判断できるように、説明を開いて見せる */
function prSection(prs: PullRequest[]): HTMLElement | null {
  if (!prs.length) return null;
  return section(
    'プルリクエスト',
    el(
      'ul',
      { class: 'pr-list' },
      ...prs.map((p) => pullRequestCard(p, PR_EXCERPT_LINES)),
    ),
  );
}

export function answerPanel(
  t: Ticket,
  comments: TicketComment[],
  pullRequests: PullRequest[],
  permit?: PermitOffer,
  operations?: RecordedOperation[],
  /** 「PR を作って続ける」を出すときの意味（core が確かめた値） */
  canOpenPullRequest?: OpenPullRequestOffer,
): HTMLElement {
  const escalation = currentEscalation(comments);
  const parsed = escalation ? parseEscalation(escalation.body) : undefined;
  const { options, hidden: permitHidden } = offeredOptions(
    parsed?.options ?? [],
    permit,
    escalation?.id,
  );
  const permitShown = options.some(isPermitOption);
  const requested = escalation?.marker?.attrs.requested === '1';
  const choice = choices.get(t.id);
  let selected = options.find(
    (o) =>
      escalation &&
      choice?.commentId === escalation.id &&
      o.number === choice.number,
  );

  const text = el('textarea', { rows: '3', id: `answer-text-${t.number}` });
  text.value = drafts.get(t.id) ?? '';
  const textLabel = el('label', {
    class: 'answer-label',
    for: text.id,
  });
  const pasteKey = `${t.id}#${escalation?.id ?? ''}`;
  const pasteText = el('textarea', {
    rows: '5',
    id: `answer-paste-${t.number}`,
    class: 'answer-paste',
  });
  pasteText.value = pastes.get(pasteKey) ?? '';
  const pasteLabel = el('label', { class: 'answer-label', for: pasteText.id });
  const composeBox = el('div', { class: 'answer-compose' });
  const pasteBox = el(
    'div',
    { class: 'answer-compose' },
    pasteLabel,
    pasteText,
  );
  const status = el('p', { class: 'answer-error' }, '');
  const submit = el('button', { type: 'button' }, '');
  // 押せないときの理由。送信中は出さない
  const why = el('span', { class: 'answer-why muted' });
  let busy = false;
  const controls: (
    | HTMLButtonElement
    | HTMLTextAreaElement
    | HTMLInputElement
  )[] = [];

  // 選択と書きかけに合わせて、補足欄の名前・送るボタンの名前と、押せるかを直す
  const sync = () => {
    const extra = text.value;
    textLabel.textContent = selected
      ? '補足（任意）'
      : '方針を自分の言葉で書く';
    text.placeholder = selected
      ? '選んだ答えに添えたいことがあれば'
      : '選択肢に当てはまらないときは、方針をここに書く';
    submit.textContent = submitLabel(selected, extra);
    // 許可には補足を付けない（許可するのは、見せた操作だけ）
    composeBox.hidden = Boolean(selected && isPermitOption(selected));
    const asksPaste = Boolean(selected?.needsInput);
    pasteBox.hidden = !asksPaste;
    pasteLabel.textContent = selected?.inputHint ?? '';
    pasteText.placeholder = '出力をそのまま貼ってください';
    const blocker = sendBlocker(selected, extra, pasteText.value);
    submit.disabled = busy || Boolean(blocker);
    why.textContent = busy ? '' : (blocker ?? '');
    for (const c of controls) c.disabled = busy;
  };
  text.addEventListener('input', () => {
    drafts.set(t.id, text.value);
    sync();
  });
  pasteText.addEventListener('input', () => {
    pastes.set(pasteKey, pasteText.value);
    sync();
  });

  const setBusy = (next: boolean) => {
    busy = next;
    sync();
  };

  const send = () => {
    const answer = answerText(selected, text.value, pasteText.value);
    if (
      !answer.trim() ||
      busy ||
      sendBlocker(selected, text.value, pasteText.value)
    )
      return;
    status.textContent = '';
    setBusy(true);
    // 成功すると実行が始まり、onRunState が詳細を描き直す。失敗したときだけ操作を戻す
    void submitAnswer(
      t,
      escalation,
      selected,
      text.value,
      pasteText.value,
      permit,
    ).catch((e: unknown) => {
      status.textContent = sendFailure(errorText(e));
      setBusy(false);
    });
  };
  submit.addEventListener('click', send);

  const group = `answer-${t.number}`;
  const cards = options.map((o) =>
    optionCard(o, group, o === selected, () => {
      selected = o;
      if (escalation)
        choices.set(t.id, { commentId: escalation.id, number: o.number });
      sync();
    }),
  );
  controls.push(
    text,
    pasteText,
    ...cards.map((c) => c.querySelector('input') as HTMLInputElement),
  );
  composeBox.append(textLabel, text);
  sync();

  return el(
    'div',
    { class: 'answer-panel' },
    // 見出しは聞かれていること。見出し（headline）は、その短い言い直しなので、質問があるときは出さない
    parsed?.question && parsed.question !== GENERIC_QUESTION
      ? el('h3', { class: 'answer-title' }, parsed.question)
      : parsed?.headline
        ? el('p', { class: 'answer-headline' }, parsed.headline)
        : null,
    parsed?.explanations?.length
      ? explanationBlock(
          requested
            ? parsed.explanations.filter((x) => !x.note)
            : parsed.explanations,
          !requested,
        )
      : null,
    parsed?.background && !requested
      ? section(
          '背景',
          el('p', { class: 'answer-background' }, parsed.background),
        )
      : null,
    !parsed?.structured && !parsed?.question && escalation
      ? el(
          'div',
          { class: 'answer-raw' },
          commentBody(stripMarkers(escalation.body)),
        )
      : null,
    operationBlock({
      ...(permit && permitShown ? { permit } : {}),
      operations,
      blocked: parsed?.blocked,
      kind: escalation?.marker?.attrs.reason,
      mode: operationMode(escalation?.marker?.attrs),
    }),
    cards.length
      ? el(
          'div',
          {
            class: 'answer-options',
            role: 'radiogroup',
            'aria-label': '選択肢',
          },
          ...cards,
        )
      : null,
    permitHidden ? el('p', { class: 'muted' }, PERMIT_UNAVAILABLE) : null,
    canOpenPullRequest
      ? openPrButton(t.id, undefined, canOpenPullRequest)
      : null,
    prSection(pullRequests),
    // 勧める案が無いときの「勧めない理由」は、決める助けにならないので出さない
    parsed?.recommendedReason && options.some((o) => o.recommended)
      ? section(
          recommendWords(options.find((o) => o.recommended)?.recommendedBy)
            .reason,
          el('p', { class: 'answer-reason' }, parsed.recommendedReason),
        )
      : null,
    parsed?.lookAt.length
      ? section('見てほしいもの', lookAtList(parsed.lookAt, pullRequests))
      : null,
    pasteBox,
    composeBox,
    el(
      'div',
      { class: 'row' },
      submit,
      why,
      el(
        'a',
        {
          href: '#',
          onclick: (e: Event) => {
            e.preventDefault();
            void window.twin.openGitHub(escalation?.url ?? t.url);
          },
        },
        'Issue を開く',
      ),
    ),
    status,
  );
}
