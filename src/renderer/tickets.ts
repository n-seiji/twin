import type {
  RunEvent,
  RunState,
  Stage,
  Ticket,
  TicketComment,
  TicketDetail,
} from '../shared/types';
import { boardView, repoSquare } from './board-view';
import { commentBody, pullRequestSection } from './body-view';
import { STAGES, localizeStages, repoName, stageLabel } from './board';
import { chevronLeft, clear, el, errorText } from './dom';
import { parseEscalation } from './escalation-view';
import {
  EMPTY_COMMENTS_TEXT,
  describeAction,
  emptyLogText,
  stripMarkers,
  summarizeRun,
} from './run-view';

/** チケット一覧と詳細（仕様書 15 章）。データは GitHub Issue からだけ得る */

const STATUS_TEXT: Record<string, string> = {
  done: '完了しました',
  escalated: '本人の判断待ちで止まりました',
  waiting: '本人の返答待ちです',
  failed: '失敗しました',
  budget: '予算の上限で止まりました',
  canceled: '中止しました',
  paused: '一区切りで止まりました。もう一度実行すると続きから進めます',
};

const events = new Map<string, RunEvent[]>();
let runState: RunState = {};

type Tab = 'log' | 'comments';

/** 左の一覧（sidebar）と、右の詳細（detail）。両方を同時に見せる */
export function mountTickets(
  sidebar: HTMLElement,
  detailRoot: HTMLElement,
): void {
  let selected: string | undefined;
  let renderedId: string | undefined;
  let tickets: Ticket[] = [];
  let tab: Tab = 'log';
  let detailSeq = 0;
  // 分身がもう動いた課題か（「始める」と「続きを進める」の出し分けと、空の案内に使う）
  let started = false;

  const show = (id?: string) => {
    selected = id;
    drawList();
    void renderDetail();
    window.dispatchEvent(new CustomEvent('twin:ticket-selected'));
  };

  // ---- 一覧 ----
  const listStatus = el('span', { class: 'muted' });
  const groupsBox = el('div', { class: 'groups' });

  const repoSelect = el('select');
  const title = el('input', {
    type: 'text',
    placeholder: '課題（例: ログインが面倒）',
  });
  const body = el('textarea', {
    rows: '4',
    placeholder: '詳しく（任意）。分かっていることや困っている場面など',
  });
  const adoptInput = el('input', {
    type: 'text',
    placeholder: 'owner/repo#123 か Issue の URL',
  });
  const formStatus = el('span', { class: 'muted' });

  const createForm = el(
    'details',
    { class: 'new' },
    el('summary', {}, '新しい課題を渡す'),
    el('label', { class: 'field' }, el('span', {}, 'リポジトリ'), repoSelect),
    title,
    body,
    el(
      'div',
      { class: 'row' },
      el(
        'button',
        {
          type: 'button',
          onclick: () => {
            formStatus.textContent = 'Issue を作っています…';
            void window.twin
              .createTicket(repoSelect.value, title.value, body.value)
              .then((t) => {
                title.value = '';
                body.value = '';
                formStatus.textContent = '';
                void renderList().then(() => show(t.id));
              })
              .catch((e: unknown) => (formStatus.textContent = errorText(e)));
          },
        },
        'Issue を作る',
      ),
      formStatus,
    ),
    el('p', { class: 'muted' }, 'または、既存の Issue を任せる'),
    el(
      'div',
      { class: 'row' },
      adoptInput,
      el(
        'button',
        {
          type: 'button',
          class: 'secondary',
          onclick: () => {
            formStatus.textContent = 'ラベルを付けています…';
            void window.twin
              .adoptTicket(adoptInput.value)
              .then((t) => {
                adoptInput.value = '';
                formStatus.textContent = '';
                void renderList().then(() => show(t.id));
              })
              .catch((e: unknown) => (formStatus.textContent = errorText(e)));
          },
        },
        '任せる',
      ),
    ),
  );

  const renderList = async () => {
    const o = await window.twin.overview().catch(() => undefined);
    const repos = o?.config.repos ?? [];
    clear(repoSelect, ...repos.map((r) => el('option', { value: r }, r)));
    if (!repos.length) {
      tickets = [];
      drawList();
      listStatus.textContent = '「設定」で扱うリポジトリを追加してください';
      return;
    }
    listStatus.textContent = '読み込み中…';
    try {
      tickets = await window.twin.listTickets();
      drawList();
      listStatus.textContent = tickets.length
        ? ''
        : '分身に任せた Issue（twin ラベル付き）はまだありません';
    } catch (error) {
      listStatus.textContent = `読み込めませんでした: ${errorText(error)}`;
    }
  };

  const glyph = (t: Ticket) =>
    runState.running === t.id
      ? el('i', { class: 'live-dot' })
      : el('span', {
          class: `glyph${t.stage === 'done' ? ' done' : ''}`,
          'aria-hidden': 'true',
        });

  const ticketLine = (t: Ticket) => {
    const waiting = t.needsHuman && runState.running !== t.id;
    return el(
      'li',
      {
        class: `ticket${t.id === selected ? ' selected' : ''}${waiting ? ' waiting' : ''}`,
        title: `${t.repo}#${t.number} ${t.title}`,
        onclick: () => show(t.id),
      },
      glyph(t),
      el('span', { class: 'ticket-name' }, t.title),
      waiting ? el('span', { class: 'flag' }, '判断待ち') : null,
    );
  };

  // repo ごとにまとめる。順番は一覧（更新が新しい順）に最初に出た順
  const drawList = () => {
    const repos = [...new Set(tickets.map((t) => t.repo))];
    clear(
      groupsBox,
      ...repos.map((repo) => {
        const items = tickets.filter((t) => t.repo === repo);
        const waiting = items.filter(
          (t) => t.needsHuman && runState.running !== t.id,
        ).length;
        const running = items.filter((t) => runState.running === t.id).length;
        return el(
          'section',
          { class: 'group' },
          el(
            'h3',
            { title: repo },
            repoSquare(repo),
            el('span', { class: 'repo-name' }, repoName(repo)),
            waiting
              ? el('span', { class: 'flag' }, `判断待ち ${waiting}`)
              : null,
            running
              ? el('span', { class: 'count' }, `実行中 ${running}`)
              : null,
          ),
          el('ul', { class: 'tickets' }, ...items.map(ticketLine)),
        );
      }),
    );
    if (!selected) renderBoard();
  };

  clear(
    sidebar,
    createForm,
    el(
      'div',
      { class: 'row between list-tools' },
      listStatus,
      el(
        'button',
        {
          type: 'button',
          class: 'secondary small',
          onclick: () => void renderList(),
        },
        '更新',
      ),
    ),
    groupsBox,
  );

  // ---- 詳細 ----
  const nowBox = el('section', { class: 'now' });
  const logList = el('div', { class: 'log' });

  const eventLine = (e: RunEvent) =>
    el(
      'div',
      { class: `ev ev-${e.kind}` },
      el('time', {}, new Date(e.at).toLocaleTimeString()),
      ' ',
      e.kind === 'stage' ? localizeStages(e.text) : e.text,
    );

  // 連続する tool は 1 つの <details> に畳む。最新のまとまりだけ開いておき、過去分は閉じたままにする
  const groupBody = (entries: RunEvent[], latest: boolean) => {
    const nodes: Node[] = [];
    for (let i = 0; i < entries.length; ) {
      const e = entries[i]!;
      if (e.kind === 'agent') {
        nodes.push(el('p', { class: 'thought' }, e.text));
        i++;
      } else if (e.kind === 'tool') {
        const run: RunEvent[] = [];
        while (i < entries.length && entries[i]!.kind === 'tool')
          run.push(entries[i++]!);
        nodes.push(
          el(
            'details',
            { class: 'tools', open: latest && i === entries.length },
            el('summary', {}, `道具を ${run.length} 回使った`),
            ...run.map(eventLine),
          ),
        );
      } else {
        nodes.push(eventLine(e));
        i++;
      }
    }
    return nodes;
  };

  const renderLog = (id: string) => {
    const { current, stages } = summarizeRun(events.get(id) ?? []);
    const running = runState.running === id;
    // 読み返している最中は一番下へ飛ばさない
    const atBottom =
      logList.scrollHeight - logList.scrollTop - logList.clientHeight < 24;
    clear(
      nowBox,
      ...(running && current
        ? [
            el(
              'h3',
              {},
              'いま考えていること',
              current.stage
                ? el('span', { class: 'count' }, stageLabel(current.stage))
                : null,
              el('i', { class: 'live-dot' }),
            ),
            current.thought
              ? el('p', { class: 'now-thought' }, current.thought)
              : el(
                  'p',
                  { class: 'now-thought' },
                  current.action
                    ? describeAction(current.action)
                    : '作業しています',
                ),
            current.thought && current.action
              ? el(
                  'div',
                  { class: 'now-action' },
                  describeAction(current.action),
                )
              : null,
            current.action
              ? el(
                  'details',
                  { class: 'now-raw' },
                  el('summary', {}, '詳細'),
                  el('pre', {}, current.action),
                )
              : null,
          ]
        : []),
    );
    clear(
      logList,
      ...(stages.length
        ? stages.map((g, i) =>
            el(
              'div',
              { class: 'stage-group' },
              el('h4', {}, g.stage ? stageLabel(g.stage) : 'その他'),
              ...groupBody(g.entries, i === stages.length - 1),
            ),
          )
        : [
            el(
              'p',
              { class: 'empty' },
              running
                ? '分身が作業を始めています。記録がここに出てきます。'
                : emptyLogText(started),
            ),
          ]),
    );
    if (atBottom) logList.scrollTop = logList.scrollHeight;
  };

  const renderBoard = () => {
    renderedId = undefined;
    detailRoot.classList.add('board-mode');
    clear(detailRoot, boardView(tickets, runState.running, events, show));
  };

  const renderDetail = async () => {
    const id = selected;
    if (!id) return renderBoard();
    const seq = ++detailSeq;
    detailRoot.classList.remove('board-mode');
    // 同じチケットの描き直しでは、読み込み中の表示に差し替えない（画面が一瞬空になる）
    if (renderedId !== id)
      clear(detailRoot, el('p', { class: 'muted' }, '読み込み中…'));
    let detail: TicketDetail;
    try {
      detail = await window.twin.getTicket(id);
    } catch (error) {
      if (seq === detailSeq)
        clear(detailRoot, el('p', { class: 'muted' }, errorText(error)));
      return;
    }
    if (seq !== detailSeq) return;
    const t = detail.ticket;
    const running = runState.running === id;
    const busy = Boolean(runState.running) && !running;
    const last =
      runState.lastStatus?.ticket === id
        ? STATUS_TEXT[runState.lastStatus.status]
        : undefined;
    // 実行中は、Issue のラベルがまだ残っていても答えさせない
    const answering = t.needsHuman && !running;
    started = t.stage !== 'problem' || detail.comments.some((c) => c.byTwin);

    const tabButton = (id: Tab, label: string) =>
      el(
        'button',
        {
          type: 'button',
          class: 'tab',
          role: 'tab',
          'data-tab': id,
          onclick: () => setTab(id),
        },
        label,
      );
    const tabs = [
      tabButton('log', '実行の記録'),
      tabButton(
        'comments',
        `経緯（Issue のコメント ${detail.comments.length} 件）`,
      ),
    ];
    const panes: Record<Tab, HTMLElement> = {
      log: el('div', { class: 'pane' }, logList),
      comments: el(
        'div',
        { class: 'pane' },
        detail.comments.length
          ? el('ol', { class: 'comments' }, ...detail.comments.map(commentItem))
          : el('p', { class: 'empty' }, EMPTY_COMMENTS_TEXT),
      ),
    };
    const setTab = (next: Tab) => {
      tab = next;
      for (const b of tabs) {
        const active = b.dataset.tab === tab;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      }
      panes.log.hidden = tab !== 'log';
      panes.comments.hidden = tab !== 'comments';
    };

    const scrollTop = detailRoot.parentElement?.scrollTop ?? 0;
    clear(
      detailRoot,
      el(
        'header',
        { class: 'detail-head' },
        el(
          'button',
          { type: 'button', class: 'link back', onclick: () => show() },
          chevronLeft(),
          'ボードへ',
        ),
        el('h2', { class: 'ticket-title' }, t.title),
        el(
          'p',
          { class: 'muted' },
          el(
            'a',
            {
              href: '#',
              onclick: (e: Event) => {
                e.preventDefault();
                void window.twin.openGitHub(t.url);
              },
            },
            `${t.repo}#${t.number}`,
          ),
          t.state === 'closed' ? ' ・ 閉じています' : '',
        ),
        stageBar(t.stage),
        el(
          'div',
          { class: 'row run-row' },
          running
            ? el(
                'button',
                {
                  type: 'button',
                  class: 'danger',
                  onclick: () => void window.twin.stopRun(),
                },
                '中止',
              )
            : t.stage === 'done' || t.state === 'closed'
              ? null
              : el(
                  'button',
                  {
                    type: 'button',
                    class: answering ? 'secondary' : '',
                    disabled: busy,
                    onclick: () => {
                      events.set(id, []);
                      void window.twin.runTicket(id).catch((e: unknown) =>
                        addEvent({
                          ticket: id,
                          kind: 'error',
                          text: errorText(e),
                          at: new Date().toISOString(),
                        }),
                      );
                    },
                  },
                  started ? '続きを進める' : '始める',
                ),
          el(
            'span',
            { class: 'muted' },
            running
              ? '実行中…'
              : busy
                ? `${runState.running} を実行中`
                : (last ?? ''),
          ),
        ),
      ),
      answering ? answerPanel(t, detail.comments) : null,
      requestSection(t.body),
      pullRequestSection(detail.pullRequests, detail.pullRequestErrors),
      nowBox,
      el('div', { class: 'tabs', role: 'tablist' }, ...tabs),
      panes.log,
      panes.comments,
    );
    renderedId = id;
    setTab(tab);
    renderLog(id);
    if (detailRoot.parentElement)
      detailRoot.parentElement.scrollTop = scrollTop;
  };

  const addEvent = (e: RunEvent) => {
    const list = events.get(e.ticket) ?? [];
    list.push(e);
    events.set(e.ticket, list.slice(-500));
    if (selected === e.ticket) renderLog(e.ticket);
    else if (!selected && runState.running === e.ticket) renderBoard();
    // ステージが変わったら Issue を読み直す
    if (
      selected === e.ticket &&
      (e.kind === 'stage' || e.kind === 'escalated') &&
      /進みました|戻ります|本人に確認/.test(e.text)
    )
      void renderDetail();
  };

  window.twin.onRunEvent(addEvent);
  // 実行の開始・終了で、Issue のラベル（要判断）と一覧の並びが変わるので、どちらも読み直す
  window.twin.onRunState((s) => {
    runState = s;
    void renderList();
    void renderDetail();
  });
  window.addEventListener('twin:config', () => void renderList());

  void window.twin.runState().then((s) => {
    runState = s;
    drawList();
  });
  renderBoard();
  void renderList();
}

function stageBar(current: Stage): HTMLElement {
  const index = STAGES.findIndex((s) => s.id === current);
  return el(
    'ol',
    { class: 'stagebar' },
    ...STAGES.map((s, i) =>
      el(
        'li',
        { class: i < index ? 'past' : i === index ? 'current' : '' },
        s.label,
      ),
    ),
  );
}

/** Issue 本人の文章（依頼）。長いときは数行で畳み、「全文を読む」で開く */
function requestSection(body: string): HTMLElement {
  const text = stripMarkers(body);
  const box = el(
    'div',
    { class: 'request-body clamped' },
    text ? commentBody(text) : el('p', { class: 'muted' }, '本文はありません'),
  );
  const toggle = el(
    'button',
    {
      type: 'button',
      class: 'link more',
      hidden: true,
      onclick: () => {
        const folded = box.classList.toggle('clamped');
        toggle.textContent = folded ? '全文を読む' : '閉じる';
      },
    },
    '全文を読む',
  );
  // 描いたあとで高さを測り、はみ出すときだけ畳んで見せる
  requestAnimationFrame(() => {
    if (box.scrollHeight > box.clientHeight + 1) toggle.hidden = false;
    else box.classList.remove('clamped');
  });
  return el(
    'section',
    { class: 'request' },
    el('h3', {}, 'Issue の本文'),
    box,
    toggle,
  );
}

function commentItem(c: TicketComment): HTMLElement {
  const text = stripMarkers(c.body);
  const kind = c.marker?.kind;
  return el(
    'li',
    {
      class: `comment${c.byTwin ? ' twin' : ' human'}${kind ? ` kind-${kind}` : ''}`,
    },
    el(
      'div',
      { class: 'row between muted' },
      el(
        'span',
        {},
        c.byTwin ? `分身${kind ? `（${kind}）` : ''}` : `@${c.author}`,
      ),
      el('time', {}, new Date(c.createdAt).toLocaleString()),
    ),
    commentBody(text),
    kind === 'decision'
      ? el(
          'div',
          { class: 'muted' },
          `賛成 ${c.thumbsUp} ・ 反対 ${c.thumbsDown}`,
        )
      : null,
  );
}

/** 本人への確認に、アプリの中で答える。返答は Issue のコメントとして書かれ、続けて実行が始まる */
function answerPanel(t: Ticket, comments: TicketComment[]): HTMLElement {
  const escalation = comments.findLast((c) => c.marker?.kind === 'escalation');
  const parsed = escalation ? parseEscalation(escalation.body) : undefined;
  const text = el('textarea', {
    rows: '3',
    placeholder: '番号でなく、方針を自分の言葉で書いてもよい',
  });
  const status = el('p', { class: 'answer-error' });
  const controls: (HTMLButtonElement | HTMLTextAreaElement)[] = [text];

  const send = (answer: string) => {
    if (!answer.trim()) return;
    status.textContent = '';
    controls.forEach((c) => (c.disabled = true));
    // 成功すると実行が始まり、onRunState が詳細を描き直す。失敗したときだけ操作を戻す
    void window.twin.answerTicket(t.id, answer).catch((e: unknown) => {
      status.textContent = `送れませんでした: ${errorText(e)}`;
      controls.forEach((c) => (c.disabled = false));
    });
  };

  const optionButtons = (parsed?.options ?? []).map((o) =>
    el(
      'button',
      {
        type: 'button',
        class: o.recommended ? '' : 'secondary',
        onclick: () => send(`${o.number}. ${o.text}`),
      },
      o.recommended ? `${o.text}（推奨）` : o.text,
    ),
  );
  const submit = el(
    'button',
    { type: 'button', onclick: () => send(text.value) },
    '送信',
  );
  controls.push(...optionButtons, submit);

  return el(
    'div',
    { class: 'answer-panel' },
    el(
      'h3',
      { class: 'answer-title' },
      el('span', { class: 'flag' }, 'あなたの番'),
      '分身が判断を求めています',
    ),
    parsed?.question
      ? el('p', { class: 'answer-question' }, parsed.question)
      : null,
    optionButtons.length
      ? el('div', { class: 'answer-options' }, ...optionButtons)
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
