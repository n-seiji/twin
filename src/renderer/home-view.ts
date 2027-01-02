import type { RunState, Ticket } from '../shared/types';
import { refreshPullRequestTimes } from './body-view';
import type { Briefing } from './briefing';
import {
  chatScroll,
  followBottom,
  chatPreview,
  entryViews,
  refLink,
  type ConversationDeps,
  type EntryCache,
} from './conversation-view';
import {
  applyingView,
  consultationView,
  isApplying,
  replyTarget,
  reportNotice,
  type ConsultDeps,
} from './consult-view';
import type { Consultation } from './consultation-queue';
import { clear, el, syncRows } from './dom';
import { trackHomeFocus } from './home-focus';
import { chatScrollTarget, repoName, stageNow } from './home';
import { currentKinds } from './kinds';
import { replyBox, type ReplyScope } from './reply-box';
import type { FlowChange, ReplyFlow, ReplyTarget } from './reply-flow';
import {
  ANSWERED_STOPPED_TEXT,
  QUEUED_TEXT,
  STOP_LABEL,
  UNQUEUE_LABEL,
  activeTickets,
} from './run-state';
import { loadVoiceOn, saveVoiceOn } from './view-state';
import { briefingText, createVoice, webAudioPlayer } from './voice';
import { barParts, type Counts } from './ticket-list';

/**
 * ホームは 1 本の会話。一番上に、あなたの番・動いている・今日終わった件数の帯、その下に分身がいまの状況を言う 1 段落、会話の履歴、いまの相談、分身がいま進めているもの、一番下に 1 つの入力欄。
 * 入力欄と会話の外枠は 1 度だけ作り、一覧の読み直しや実行の知らせで描き直すのは会話の中身だけ
 * （入力の文字、フォーカス、スクロールの位置を、描き直しで失わない）
 */

const examplesOf = (stopped: Ticket | undefined): string[] => [
  ...(stopped ? [`#${stopped.number} はなぜ止まった？`] : []),
  'いま何をしてる？',
  '今日は何をした？',
];

export interface HomeArgs {
  tickets: Ticket[];
  runState: RunState;
  liveLine: (id: string) => string;
  open: (id: string) => void;
  /** そのチケットの実行を止める、または順番から外す */
  stop: (id: string) => void;
  /** 答えは投稿済みなのに、実行が動いていないチケット（本人が止めた、または失われた） */
  answeredStopped: Ticket[];
  /** 途中で止まったままのものの先頭（「なぜ止まった？」の例に使う） */
  stopped: Ticket | undefined;
  /** そのチケットを、投稿済みの答えから続ける */
  resume: (id: string) => void;
  /** 上の帯の件数（モデルを呼ばず、一覧と実行状態から数える） */
  counts: Counts;
  /** 件数の帯の下で、分身が言ういまの状況（モデルを呼ばず、一覧と実行状態から組み立てる）。最初の読み込みが済むまでは無い */
  briefing: Briefing | undefined;
  /** 帯の「あなたの番」から、あなたの番のチケットだけの一覧を開く */
  showOwnerTurn: () => void;
  /** 相談の列（先頭が、いま本人に来ている 1 つ） */
  queue: Consultation[] | undefined;
  consult: ConsultDeps;
  /** 先頭の相談を、列の後ろへ回す */
  defer: (c: Consultation) => void;
}

/** 1 チケット 1 行。名前の部分が、そのチケットを開くボタン。右の操作は、行の種類ごと */
function workingItem(
  args: HomeArgs,
  t: Ticket,
  line: HTMLElement,
  action: HTMLElement,
): HTMLElement {
  return el(
    'div',
    { class: 'working-item' },
    el(
      'button',
      {
        type: 'button',
        class: 'working-row',
        'data-focus': `open:${t.id}`,
        onclick: () => args.open(t.id),
      },
      el('span', { class: 'working-id' }, `${repoName(t.repo)}#${t.number}`),
      el('span', { class: 'working-stage' }, stageNow(t, currentKinds())),
      line,
    ),
    action,
  );
}

/**
 * 分身がいま進めているもの。動いているものと順番待ちを、1 チケット 1 行で。
 * そのあとに、答えは投稿済みなのに止まっているもの（「返事済み・止まっています」と、続きを進めるボタン）
 */
function workingRows(args: HomeArgs, consulting: boolean): HTMLElement | null {
  const active = activeTickets(args.tickets, args.runState);
  if (!args.briefing) return null;
  if (consulting && !active.length && !args.answeredStopped.length) return null;
  const rows = [
    ...active.map(({ id, ticket: t, phase }) => {
      const stop = el(
        'button',
        {
          type: 'button',
          class: 'danger small',
          'data-focus': `${phase}:${id}`,
          onclick: () => args.stop(id),
        },
        phase === 'running' ? STOP_LABEL : UNQUEUE_LABEL,
      );
      if (!t)
        return el(
          'div',
          { class: 'working-item unlisted' },
          el('span', { class: 'working-id' }, id),
          el(
            'span',
            { class: 'working-stage' },
            phase === 'running' ? '一覧にない実行' : '一覧にない実行・順番待ち',
          ),
          stop,
        );
      return workingItem(
        args,
        t,
        el(
          'span',
          { class: 'live-line', 'data-ticket': id },
          phase === 'running' ? args.liveLine(id) : QUEUED_TEXT,
        ),
        stop,
      );
    }),
    ...args.answeredStopped.map((t) =>
      workingItem(
        args,
        t,
        el('span', { class: 'live-line' }, ANSWERED_STOPPED_TEXT),
        el(
          'button',
          {
            type: 'button',
            class: 'small',
            'data-focus': `resume:${t.id}`,
            onclick: () => args.resume(t.id),
          },
          '続きを進める',
        ),
      ),
    ),
  ];
  return el(
    'section',
    { class: 'home-working' },
    el('h4', { class: 'cv-label' }, '分身がいま進めているもの'),
    rows.length
      ? el('div', {}, ...rows)
      : el('p', { class: 'muted' }, 'いま動いているものはありません'),
  );
}

export interface Home {
  root: HTMLElement;
  /** 入力欄（受け取った内容と数える行を含む）。これが画面の中にあるときだけ、数えている返答を渡せる */
  input: HTMLElement;
  render: (args: HomeArgs, change?: FlowChange) => void;
  /** 入力欄が空のとき、文を入れてカーソルを置く（送らない） */
  prefill: (text: string) => void;
}

/** 入力の宛先。答えている最中は、どの相談にも向けない（打った文は「分身に聞く」へ）。中身を読めていない相談には、まだ向けられない */
function scopeOf(
  current: Consultation | undefined,
  target: ReplyTarget | undefined,
): ReplyScope {
  if (!current) return { kind: 'none' };
  return target ? { kind: 'ready', target } : { kind: 'loading' };
}

interface ScrollMemory {
  key: string | undefined;
  end: unknown;
}

/** 会話の中の、分身の一番新しい返事（画面にだけある一言は除く）。履歴と区別するための印（時刻と文）も返す */
function lastReply(flow: ReplyFlow): { key: string; text: string } | undefined {
  for (const e of flow.state().entries.toReversed())
    if (e.kind === 'chat' && e.message.role === 'assistant' && !e.local)
      return { key: `${e.message.at}|${e.message.text}`, text: e.message.text };
  return undefined;
}

export function mountHome(
  flow: ReplyFlow,
  conversation: ConversationDeps,
): Home {
  // ---- 声（R-31）。切が既定。失敗しても画面は壊さず、1 行だけ静かに知らせる ----
  const voiceNote = el('span', { class: 'voice-note', role: 'status' });
  const voice = createVoice(
    {
      speak: (text) => window.twin.speak(text),
      ...webAudioPlayer(),
      fail: (error) => {
        console.error('voice:', error);
        voiceNote.textContent = '声を出せませんでした';
      },
    },
    loadVoiceOn(),
  );
  const voiceButton = el(
    'button',
    { type: 'button', class: 'voice-toggle', 'aria-pressed': 'false' },
    '声で聞く',
  );
  const syncVoice = () =>
    voiceButton.setAttribute('aria-pressed', String(voice.on()));
  voiceButton.addEventListener('click', () => {
    voiceNote.textContent = '';
    voice.set(!voice.on());
    saveVoiceOn(voice.on());
    syncVoice();
  });
  syncVoice();
  // 声に出すのは、いま来た返事だけ。履歴の読み込み（'history'）では読まず、読み込んだ分も「読んだあと」として覚える
  let heard = lastReply(flow)?.key;
  flow.subscribe((change) => {
    if (change !== 'entries' && change !== 'history') return;
    const reply = lastReply(flow);
    const fresh = change === 'entries' && reply && reply.key !== heard;
    heard = reply?.key;
    if (fresh) voice.reply(reply.text);
  });

  const cache: EntryCache = new WeakMap();
  const notice = el('div');
  const before = el('div');
  const consult = el('div');
  const after = el('div');
  const tail = el('div');
  const col = el(
    'div',
    { class: 'conv-col' },
    notice,
    before,
    consult,
    after,
    tail,
  );
  const scroll = el('div', { class: 'conv-scroll' }, col);
  const position = chatScroll(scroll);
  const prepareFocus = trackHomeFocus(col);
  const box = replyBox(flow, '分身への返事、質問、頼みごと', 'home');
  const bar = el('div', { class: 'conv-status', role: 'status', hidden: true });
  // 件数の帯と同じく、会話のスクロールの外に固定する（履歴が長くても、いつも見える）。読み上げの対象にはしない（帯が role="status" で、同じ件数を読む）
  const note = el('div', { class: 'conv-briefing' });
  // 読み上げるのは状況の文なので、ボタンはその横に置く（文を差し替えても同じ要素を付け直す）
  const voiceBox = el('div', { class: 'voice' }, voiceNote, voiceButton);
  const root = el(
    'div',
    { class: 'conv' },
    bar,
    note,
    scroll,
    el(
      'div',
      { class: 'conv-foot' },
      el('div', { class: 'conv-col' }, box.root),
    ),
  );
  let card: { deps: ConsultDeps; key: string; node: HTMLElement } | undefined;
  // 別の面で PR 作成ボタンが作られると、進捗の通知先がその面に移る。
  window.addEventListener('twin:view', () => {
    card = undefined;
  });

  function showConsult(
    c: Consultation,
    deps: ConsultDeps,
    target?: ReplyTarget,
  ) {
    const forced = flow.forced(target?.key ?? '');
    // ボタンが閉じ込めるチケットの版、確認、許可の対象、PR の head も比べる。鍵は DOM に出さない。
    const key = JSON.stringify([
      c,
      c.tickets.map((t) => [
        deps.detailOf(t),
        deps.headlineOf(t),
        deps.reasonOf(t),
        deps.errorOf(t),
        deps.unchecked.get(t.id),
        deps.actions.pendingTidy(t.id),
      ]),
      currentKinds(),
      flow.state().phase.kind !== 'idle',
      forced.all,
      [...forced.options],
    ]);
    if (card?.deps === deps && card.key === key) {
      refreshPullRequestTimes(card.node);
      return card.node;
    }
    const node = consultationView(c, deps, { tidy: true, place: 'home', box })!;
    card = { deps, key, node };
    return node;
  }

  let last: ScrollMemory = { key: undefined, end: undefined };

  /** 会話の上に固定する件数の帯。全部 0 件なら隠す。「あなたの番」だけ、押すと一覧が開く */
  function renderBar(args: HomeArgs): void {
    const parts = args.briefing ? barParts(args.counts) : [];
    bar.hidden = parts.length === 0;
    // 60 秒ごとの読み直しで作り直すと、role="status" が毎回読み上げられる。文が変わったときだけ差し替える
    const key = parts.map((p) => p.text).join('|');
    if (bar.dataset.key === key) return;
    bar.dataset.key = key;
    clear(
      bar,
      el(
        'div',
        { class: 'conv-col conv-status-row' },
        ...parts.map((p) =>
          p.id === 'owner'
            ? el(
                'button',
                {
                  type: 'button',
                  class: 'conv-status-owner',
                  onclick: args.showOwnerTurn,
                },
                p.text,
              )
            : el('span', {}, p.text),
        ),
      ),
    );
  }

  /** 文が変わったときだけ差し替える（60 秒ごとの読み直しで、読んでいる途中の文を作り直さない） */
  function renderBriefing(args: HomeArgs): void {
    const key = JSON.stringify(args.briefing ?? null);
    if (note.dataset.key === key) return;
    note.dataset.key = key;
    note.hidden = !args.briefing;
    if (!args.briefing) return;
    voice.briefing(briefingText(args.briefing));
    clear(
      note,
      el(
        'div',
        { class: 'conv-col conv-briefing-row' },
        el(
          'p',
          {},
          ...args.briefing.map((s) =>
            'ref' in s
              ? refLink(s, args.open)
              : 'to' in s
                ? refLink({ ref: s.text, id: '' }, () =>
                    window.dispatchEvent(new CustomEvent('twin:open-budget')),
                  )
                : s.text,
          ),
        ),
        voiceBox,
      ),
    );
  }

  function render(args: HomeArgs, change?: FlowChange): void {
    renderBar(args);
    renderBriefing(args);
    const { entries, phase } = flow.state();
    // 答えている最中は、先頭の相談は画面に出ていないので、打った文を向けない
    const applying = isApplying();
    const loading = !applying && !args.queue;
    const current = applying ? undefined : args.queue?.[0];
    const target = current && replyTarget(current, args.consult);
    const at = target
      ? Math.min(flow.anchor(target.key), entries.length)
      : entries.length;
    if (!current) card = undefined;
    const shown = current
      ? showConsult(current, args.consult, target)
      : applying
        ? applyingView()
        : loading
          ? el('p', { class: 'muted' }, '相談を読み込んでいます…')
          : null;
    const top = scroll.scrollTop;
    const end = entries.at(-1);
    const key = target?.key;
    const restore = prepareFocus(
      shown,
      current?.id,
      key,
      !!current?.closed,
      top,
      (id) => {
        // 未読の課題は、まとまりが確定するまで単独で並ぶ。
        const ticket = args.queue?.find((c) => c.id === id)?.tickets[0];
        return (
          !!ticket &&
          !args.consult.detailOf(ticket) &&
          !args.consult.errorOf(ticket)
        );
      },
    );
    const destination = chatScrollTarget({
      newConsult: !!shown && (key !== last.key || change === 'history'),
      newEntry: end !== last.end && change !== 'history',
      busy: phase.kind === 'busy',
      following: position.following,
    });
    const rows = entryViews(entries, conversation, cache);
    clear(notice, reportNotice(args.consult.redraw));
    syncRows(before, rows.slice(0, at));
    clear(consult, shown);
    syncRows(after, rows.slice(at));
    clear(tail, chatPreview(flow), workingRows(args, !!shown));
    const restoredTop = restore();
    box.update({
      scope: loading ? { kind: 'loading' } : scopeOf(current, target),
      later:
        current && args.queue && args.queue.length > 1
          ? () => args.defer(current)
          : undefined,
      examples: examplesOf(args.stopped),
    });
    if (restoredTop !== undefined) scroll.scrollTop = restoredTop;
    else if (destination === 'bottom') followBottom(scroll);
    else if (destination === 'consult' && shown)
      scroll.scrollTop = Math.max(0, shown.offsetTop - 8);
    else scroll.scrollTop = top;
    last = { key, end };
  }

  return {
    root,
    input: box.root,
    render,
    prefill: box.prefill,
  };
}
