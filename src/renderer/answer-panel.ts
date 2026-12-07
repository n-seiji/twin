import type {
  PullRequest,
  RunState,
  Ticket,
  TicketComment,
} from '../shared/types';
import { PR_EXCERPT_LINES, commentBody, pullRequestCard } from './body-view';
import { recommendWords } from '../shared/escalation';
import { el, errorText } from './dom';
import {
  answerText,
  blockedSentence,
  explanationRows,
  currentEscalation,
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
): Promise<RunState> {
  const answer = answerText(selected, extra, pasted);
  const pasteKey = `${t.id}#${escalation?.id ?? ''}`;
  return window.twin.answerTicket(t.id, answer, escalation?.id).then((s) => {
    drafts.delete(t.id);
    pastes.delete(pasteKey);
    choices.delete(t.id);
    return s;
  });
}

/** 分身の説明: 止めた操作ごとに、したかったことと代わりにしたこと。質問のすぐ下、一般的な背景より先に出す */
export function explanationBlock(
  items: NonNullable<Escalation['explanations']>,
): HTMLElement {
  return el(
    'section',
    { class: 'answer-section answer-explain' },
    el('h4', { class: 'answer-label' }, '分身の説明'),
    ...items.map((x) =>
      el(
        'div',
        { class: 'answer-explain-item' },
        el('p', {}, x.action),
        el('ul', {}, ...explanationRows(x).map((r) => el('li', {}, r))),
      ),
    ),
  );
}

/** 分身が止めた操作。説明の 1 文を見せ、生のコマンドは開いたときだけ */
export function blockedBlock(
  blocked: NonNullable<Escalation['blocked']>,
  kind: string | undefined,
): HTMLElement {
  return el(
    'section',
    { class: 'answer-section answer-blocked' },
    el('h4', { class: 'answer-label' }, '止めた操作'),
    commentBody(blockedSentence(blocked, kind)),
    el(
      'details',
      { class: 'blocked-raw' },
      el('summary', {}, '実際のコマンド'),
      el('pre', {}, blocked.command),
    ),
  );
}

function lookAtList(
  items: Escalation['lookAt'],
  prs: PullRequest[],
): HTMLElement {
  if (!items.length)
    return el('p', { class: 'muted' }, '開いて確認するものは特にありません。');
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
): HTMLElement {
  const escalation = currentEscalation(comments);
  const parsed = escalation ? parseEscalation(escalation.body) : undefined;
  const options = parsed?.options ?? [];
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
  sync();

  return el(
    'div',
    { class: 'answer-panel' },
    // 見出しは聞かれていること。見出し（headline）は、その短い言い直しなので、質問があるときは出さない
    parsed?.question
      ? el('h3', { class: 'answer-title' }, parsed.question)
      : parsed?.headline
        ? el('p', { class: 'answer-headline' }, parsed.headline)
        : null,
    parsed?.explanations ? explanationBlock(parsed.explanations) : null,
    parsed?.background
      ? section(
          '背景',
          el('p', { class: 'answer-background' }, parsed.background),
        )
      : null,
    parsed?.blocked
      ? blockedBlock(parsed.blocked, escalation?.marker?.attrs.reason)
      : null,
    !parsed?.question && escalation
      ? el(
          'div',
          { class: 'answer-raw' },
          commentBody(stripMarkers(escalation.body)),
        )
      : null,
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
    prSection(pullRequests),
    parsed?.recommendedReason
      ? section(
          options.some((o) => o.recommended)
            ? recommendWords(options.find((o) => o.recommended)?.recommendedBy)
                .reason
            : 'おすすめを付けない理由',
          el('p', { class: 'answer-reason' }, parsed.recommendedReason),
        )
      : null,
    parsed?.question
      ? section('見てほしいもの', lookAtList(parsed.lookAt, pullRequests))
      : null,
    pasteBox,
    el('div', { class: 'answer-compose' }, textLabel, text),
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
