import type { Ticket, TicketComment } from '../shared/types';
import { commentBody } from './body-view';
import { el, errorText } from './dom';
import {
  currentEscalation,
  isOpenableUrl,
  parseEscalation,
  sendFailure,
  type Escalation,
} from './escalation-view';
import { stripMarkers } from './run-view';

/** 本人への確認に、アプリの中で答えるパネル。返答は Issue のコメントとして書かれ、続けて実行が始まる */

// 描き直しで消さないよう、書きかけの返答は課題ごとにここへ持つ
const drafts = new Map<string, string>();
// 返答は Issue に書いたが実行を始められなかった確認。二重に書かせないよう、確認のコメントごとに送信を止める
const posted = new Map<string, { commentId: number; message: string }>();

const section = (label: string, ...children: (Node | string | null)[]) =>
  el(
    'section',
    { class: 'answer-section' },
    el('h4', { class: 'answer-label' }, label),
    ...children,
  );

function optionButton(
  o: Escalation['options'][number],
  send: (answer: string) => void,
): HTMLButtonElement {
  return el(
    'button',
    {
      type: 'button',
      class: `answer-option${o.recommended ? ' recommended' : ''}`,
      onclick: () => send(`${o.number}. ${o.text}`),
    },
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

  const text = el('textarea', {
    rows: '3',
    placeholder: '番号でなく、方針を自分の言葉で書いてもよい',
  });
  text.value = drafts.get(t.id) ?? '';
  text.addEventListener('input', () => drafts.set(t.id, text.value));
  const status = el('p', { class: 'answer-error' }, lock?.message ?? '');
  const controls: (HTMLButtonElement | HTMLTextAreaElement)[] = [text];

  const send = (answer: string) => {
    if (!answer.trim() || controls[0]!.disabled) return;
    status.textContent = '';
    controls.forEach((c) => (c.disabled = true));
    // 成功すると実行が始まり、onRunState が詳細を描き直す。失敗したときだけ操作を戻す
    void window.twin.answerTicket(t.id, answer).then(
      () => drafts.delete(t.id),
      (e: unknown) => {
        const failure = sendFailure(errorText(e));
        status.textContent = failure.message;
        if (failure.canRetry) controls.forEach((c) => (c.disabled = false));
        else if (escalation)
          posted.set(t.id, {
            commentId: escalation.id,
            message: failure.message,
          });
      },
    );
  };

  const options = (parsed?.options ?? []).map((o) => optionButton(o, send));
  const submit = el(
    'button',
    { type: 'button', onclick: () => send(text.value) },
    '送信',
  );
  controls.push(...options, submit);
  if (lock) controls.forEach((c) => (c.disabled = true));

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
    parsed?.question
      ? el('p', { class: 'answer-question' }, parsed.question)
      : escalation
        ? el(
            'div',
            { class: 'answer-raw' },
            commentBody(stripMarkers(escalation.body)),
          )
        : null,
    options.length ? el('div', { class: 'answer-options' }, ...options) : null,
    parsed?.recommendedReason
      ? section(
          'おすすめの理由',
          el('p', { class: 'answer-reason' }, parsed.recommendedReason),
        )
      : null,
    parsed?.question
      ? section('見てほしいもの', lookAtList(parsed.lookAt))
      : null,
    text,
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
