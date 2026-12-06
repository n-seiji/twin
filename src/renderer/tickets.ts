import type {
  RunEvent,
  RunState,
  Stage,
  Ticket,
  TicketComment,
  TicketDetail,
} from '../shared/types';
import { clear, el, errorText } from './dom';
import { summarizeRun } from './run-view';

/** チケット一覧と詳細（仕様書 15 章）。データは GitHub Issue からだけ得る */

const STAGES: { id: Stage; label: string }[] = [
  { id: 'problem', label: '課題' },
  { id: 'solutions', label: '解決策' },
  { id: 'selection', label: '選択' },
  { id: 'implementation', label: '実装' },
  { id: 'review', label: 'レビュー' },
  { id: 'report', label: '共有' },
  { id: 'done', label: '完了' },
];
const stageLabel = (s: Stage) => STAGES.find((x) => x.id === s)?.label ?? s;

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

export function mountTickets(root: HTMLElement): void {
  let selected: string | undefined;
  let repos: string[] = [];

  const listView = el('div');
  const detailView = el('div');

  const show = (id?: string) => {
    selected = id;
    listView.hidden = Boolean(id);
    detailView.hidden = !id;
    if (id) void renderDetail(id);
    else void renderList();
  };

  // ---- 一覧 ----
  const listStatus = el('p', { class: 'muted' });
  const list = el('ul', { class: 'tickets' });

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
                show(t.id);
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
                show(t.id);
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
    repos = o?.config.repos ?? [];
    clear(repoSelect, ...repos.map((r) => el('option', { value: r }, r)));
    if (!repos.length) {
      clear(list);
      listStatus.textContent = '「設定」で扱うリポジトリを追加してください';
      return;
    }
    listStatus.textContent = '読み込み中…';
    try {
      const tickets = await window.twin.listTickets();
      listStatus.textContent = tickets.length
        ? ''
        : '分身に任せた Issue（twin ラベル付き）はまだありません';
      clear(list, ...tickets.map(ticketItem));
    } catch (error) {
      listStatus.textContent = `読み込めませんでした: ${errorText(error)}`;
    }
  };

  const ticketItem = (t: Ticket) =>
    el(
      'li',
      {
        class: `ticket${t.needsHuman ? ' needs-human' : ''}`,
        onclick: () => show(t.id),
      },
      el(
        'div',
        { class: 'row between' },
        el('strong', {}, t.title),
        el('span', { class: `stage stage-${t.stage}` }, stageLabel(t.stage)),
      ),
      el(
        'div',
        { class: 'muted' },
        `${t.repo}#${t.number}`,
        t.needsHuman ? el('span', { class: 'flag' }, ' ・ 要判断') : null,
        runState.running === t.id
          ? el('span', { class: 'flag running' }, ' ・ 実行中')
          : null,
      ),
    );

  clear(
    listView,
    el('section', {}, createForm),
    el(
      'section',
      {},
      el(
        'div',
        { class: 'row between' },
        el('h2', {}, 'チケット'),
        el(
          'button',
          {
            type: 'button',
            class: 'secondary',
            onclick: () => void renderList(),
          },
          '更新',
        ),
      ),
      listStatus,
      list,
    ),
  );

  // ---- 詳細 ----
  const nowBox = el('div', { class: 'now' });
  const logList = el('div', { class: 'log' });

  const eventLine = (e: RunEvent) =>
    el(
      'div',
      { class: `ev ev-${e.kind}` },
      el('time', {}, new Date(e.at).toLocaleTimeString()),
      ' ',
      e.text,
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
              'div',
              { class: 'now-label' },
              `いま考えていること${current.stage ? `（${stageLabel(current.stage)}）` : ''}`,
            ),
            el(
              'p',
              { class: 'now-thought' },
              current.thought ?? '（まだ文章はありません）',
            ),
            current.action
              ? el('div', { class: 'now-action' }, current.action)
              : null,
          ]
        : []),
    );
    clear(
      logList,
      ...stages.map((g, i) =>
        el(
          'div',
          { class: 'stage-group' },
          el('h3', {}, g.stage ? stageLabel(g.stage) : 'その他'),
          ...groupBody(g.entries, i === stages.length - 1),
        ),
      ),
    );
    if (atBottom) logList.scrollTop = logList.scrollHeight;
  };

  const renderDetail = async (id: string) => {
    clear(detailView, el('p', { class: 'muted' }, '読み込み中…'));
    let detail: TicketDetail;
    try {
      detail = await window.twin.getTicket(id);
    } catch (error) {
      clear(
        detailView,
        backButton(),
        el('p', { class: 'muted' }, errorText(error)),
      );
      return;
    }
    if (selected !== id) return;
    const t = detail.ticket;
    const running = runState.running === id;
    const busy = Boolean(runState.running) && !running;
    const last =
      runState.lastStatus?.ticket === id
        ? STATUS_TEXT[runState.lastStatus.status]
        : undefined;

    clear(
      detailView,
      el(
        'section',
        {},
        backButton(),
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
        t.needsHuman
          ? el(
              'p',
              { class: 'notice' },
              '本人の判断待ちです。',
              el(
                'a',
                {
                  href: '#',
                  onclick: (e: Event) => {
                    e.preventDefault();
                    void window.twin.openGitHub(t.url);
                  },
                },
                'Issue で返信',
              ),
              'してから、もう一度実行してください。',
            )
          : null,
        el(
          'div',
          { class: 'row' },
          running
            ? el(
                'button',
                {
                  type: 'button',
                  class: 'danger',
                  onclick: () => void window.twin.stopRun(),
                },
                '■ 中止',
              )
            : el(
                'button',
                {
                  type: 'button',
                  disabled: busy || t.stage === 'done' || t.state === 'closed',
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
                t.stage === 'problem' && !detail.comments.some((c) => c.byTwin)
                  ? '▶ 始める'
                  : '▶ 続きを進める',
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
      el('section', {}, el('h2', {}, '実行の記録'), nowBox, logList),
      el(
        'section',
        {},
        el('h2', {}, `経緯（Issue のコメント ${detail.comments.length} 件）`),
        el('ol', { class: 'comments' }, ...detail.comments.map(commentItem)),
      ),
    );
    renderLog(id);
  };

  const backButton = () =>
    el(
      'button',
      { type: 'button', class: 'link', onclick: () => show(undefined) },
      '← 一覧へ',
    );

  const addEvent = (e: RunEvent) => {
    const list = events.get(e.ticket) ?? [];
    list.push(e);
    events.set(e.ticket, list.slice(-500));
    if (selected === e.ticket) renderLog(e.ticket);
    // ステージが変わったら Issue を読み直す
    if (
      selected === e.ticket &&
      (e.kind === 'stage' || e.kind === 'escalated') &&
      /進みました|戻ります|本人に確認/.test(e.text)
    )
      void renderDetail(e.ticket);
  };

  window.twin.onRunEvent(addEvent);
  window.twin.onRunState((s) => {
    runState = s;
    if (selected) void renderDetail(selected);
    else void renderList();
  });
  window.addEventListener('twin:config', () => {
    if (!selected) void renderList();
  });

  clear(root, listView, detailView);
  void window.twin.runState().then((s) => (runState = s));
  show(undefined);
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

function commentItem(c: TicketComment): HTMLElement {
  const text = c.body
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<sub>[\s\S]*?<\/sub>/g, '')
    .trim();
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
    el('div', { class: 'body' }, text),
    kind === 'decision'
      ? el('div', { class: 'muted' }, `👍 ${c.thumbsUp}  👎 ${c.thumbsDown}`)
      : null,
  );
}
