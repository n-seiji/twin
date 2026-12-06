import type { Ticket, TicketComment } from '../shared/types';
import { commentBody } from './body-view';
import { el, errorText } from './dom';
import {
  answerText,
  blockedSentence,
  currentEscalation,
  isOpenableUrl,
  needsFreeText,
  parseEscalation,
  sendFailure,
  submitLabel,
  type Escalation,
} from './escalation-view';
import { stripMarkers } from './run-view';

/** 本人への確認に、アプリの中で答えるパネル。返答は Issue のコメントとして書かれ、続けて実行が始まる */

// 描き直しで消さないよう、書きかけの返答は課題ごとにここへ持つ
const drafts = new Map<string, string>();
// 選んだ選択肢の番号。確認のコメントごとに持ち、新しい確認に前の選択を持ち越さない
const choices = new Map<string, { commentId: number; number: number }>();
// 返答は Issue に書いたが実行を始められなかった確認。二重に書かせないよう、確認のコメントごとに送信を止める
const posted = new Map<string, { commentId: number; message: string }>();

const section = (label: string, ...children: (Node | string | null)[]) =>
  el(
    'section',
    { class: 'answer-section' },
    el('h4', { class: 'answer-label' }, label),
    ...children,
  );

/** ラジオボタン式の選択肢。矢印キーで動かせて、選んだものは枠と印で分かる */
function optionCard(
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
    el(
      'span',
      { class: 'option-body' },
      el(
        'span',
        { class: 'option-head' },
        el('span', { class: 'option-no' }, `${o.number}.`),
        el('span', { class: 'option-text' }, o.text),
        o.recommended ? el('span', { class: 'option-tag' }, 'おすすめ') : null,
      ),
      o.consequence
        ? el('span', { class: 'option-effect' }, `選ぶと: ${o.consequence}`)
        : null,
    ),
  );
}

/** 分身が止めた操作。説明の 1 文を見せ、生のコマンドは開いたときだけ */
function blockedBlock(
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

function lookAtList(items: Escalation['lookAt']): HTMLElement {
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
              l.title,
            )
          : el('span', {}, `${l.title}（${l.url}）`),
      ),
    ),
  );
}

export function answerPanel(t: Ticket, comments: TicketComment[]): HTMLElement {
  const escalation = currentEscalation(comments);
  const parsed = escalation ? parseEscalation(escalation.body) : undefined;
  const lock =
    escalation && posted.get(t.id)?.commentId === escalation.id
      ? posted.get(t.id)
      : undefined;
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
  const status = el('p', { class: 'answer-error' }, lock?.message ?? '');
  const submit = el('button', { type: 'button' }, '');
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
    submit.disabled =
      !answerText(selected, extra).trim() ||
      Boolean(selected && needsFreeText(selected) && !extra.trim());
  };
  text.addEventListener('input', () => {
    drafts.set(t.id, text.value);
    sync();
  });

  const setDisabled = (disabled: boolean) => {
    for (const c of controls) c.disabled = disabled;
    if (!disabled) sync();
  };

  const send = () => {
    const answer = answerText(selected, text.value);
    if (!answer.trim() || submit.disabled) return;
    status.textContent = '';
    setDisabled(true);
    // 成功すると実行が始まり、onRunState が詳細を描き直す。失敗したときだけ操作を戻す
    void window.twin.answerTicket(t.id, answer).then(
      () => {
        drafts.delete(t.id);
        choices.delete(t.id);
      },
      (e: unknown) => {
        const failure = sendFailure(errorText(e));
        status.textContent = failure.message;
        if (failure.canRetry) setDisabled(false);
        else if (escalation)
          posted.set(t.id, {
            commentId: escalation.id,
            message: failure.message,
          });
      },
    );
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
    submit,
    ...cards.map((c) => c.querySelector('input') as HTMLInputElement),
  );
  sync();
  if (lock) setDisabled(true);

  return el(
    'div',
    { class: 'answer-panel' },
    el(
      'h3',
      { class: 'answer-title' },
      el('span', { class: 'flag' }, 'あなたの番'),
      '分身が判断を求めています',
    ),
    parsed?.background
      ? section(
          '背景',
          el('p', { class: 'answer-background' }, parsed.background),
        )
      : null,
    parsed?.blocked
      ? blockedBlock(parsed.blocked, escalation?.marker?.attrs.reason)
      : null,
    parsed?.question
      ? el('p', { class: 'answer-question' }, parsed.question)
      : escalation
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
    parsed?.recommendedReason
      ? section(
          options.some((o) => o.recommended)
            ? 'おすすめの理由'
            : 'おすすめを付けない理由',
          el('p', { class: 'answer-reason' }, parsed.recommendedReason),
        )
      : null,
    parsed?.question
      ? section('見てほしいもの', lookAtList(parsed.lookAt))
      : null,
    el('div', { class: 'answer-compose' }, textLabel, text),
    el(
      'div',
      { class: 'row' },
      submit,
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
