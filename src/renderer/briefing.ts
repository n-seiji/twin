import type { ChatSegment } from '../shared/chat';
import type { Overview, Ticket } from '../shared/types';
import type { Consultation } from './consultation-queue';
import { closedPrHeadline } from './closed-pr';
import { stageLabel, stationName, stationNoun } from './home';
import { activeTickets } from './run-state';
import {
  buildTicketList,
  doneTodayRows,
  rowsOfGroup,
  stoppedRows,
  ticketLabel,
  type ListContext,
  type ListRow,
} from './ticket-list';

// ホームの一番上で、分身が言う「いまの状況」。モデルは呼ばず、一覧と実行状態から組み立てる。
// 音声で読み上げる文にもなるので、段階の id やラベルの名前は出さず、1 文ずつ、ふつうの話し言葉で書く。
// DOM にも保存先にも触らない純粋な関数だけを置く。

/** 押すと、設定の上限の欄へ移る文字 */
type BudgetLink = { text: string; to: 'budget' };
export type Briefing = (ChatSegment | BudgetLink)[];

const GREETING = 'おかえりなさい。';
export const EMPTY_BRIEFING =
  'いま進めているものはありません。新しい課題を渡すか、ほかに聞きたいことを書いてください。';
const BUDGET_PIECES = [
  '今月の費用が上限に達しているので、分身は次の段階へ進めません。上限は「',
  { text: '手順と任せ方', to: 'budget' },
  '」で変えられます。',
] as const;
const BUDGET_REACHED = BUDGET_PIECES.map((p) =>
  typeof p === 'string' ? p : p.text,
).join('');

export function budgetMessage({
  spentThisMonthUsd,
  config,
  costError,
  costWarning,
}: Overview) {
  if (costError)
    return costWarning
      ? costError + 'サイドバーで該当する行を確認してください。'
      : costError;
  if (spentThisMonthUsd === null)
    return '費用を集計できません。サイドバーの案内を確認してください。';
  if (spentThisMonthUsd >= config.claude.monthly_budget_usd)
    return BUDGET_REACHED;
  if (costWarning)
    return '今月の費用には見積もりが含まれます。サイドバーで該当する行を確認してください。';
  return '';
}

/** 番号を名前で言うのは、1 文につきこの件数まで。残りは「ほか N 件」 */
const NAMED_MAX = 3;

type Piece = string | { ref: string; id: string } | BudgetLink;

/** 並べた文字のかたまりを、隣り合う文字どうしつないだ 1 本の列にする */
function segmentsOf(pieces: Piece[]): Briefing {
  const out: Briefing = [];
  for (const p of pieces) {
    const last = out.at(-1);
    if (typeof p !== 'string') out.push(p);
    else if (last && 'text' in last && !('to' in last)) last.text += p;
    else out.push({ text: p });
  }
  return out;
}

/** 「#31」のように番号で言う。ほかの repo に同じ番号があるときだけ、repo の名前を添える */
const refOf =
  (ids: readonly string[]) =>
  (t: Ticket): Piece => ({
    ref: ids.some((id) => id !== t.id && id.endsWith(`#${t.number}`))
      ? ticketLabel(t)
      : `#${t.number}`,
    id: t.id,
  });

/** 「A、B、ほか N 件」。名前を言うのは NAMED_MAX 件まで */
function listed(items: Piece[][]): Piece[] {
  const named = items.slice(0, NAMED_MAX);
  const rest = items.length - named.length;
  return [
    ...named.flatMap((item, i) => (i ? ['、', ...item] : item)),
    ...(rest > 0 ? [`、ほか ${rest} 件`] : []),
  ];
}

function activeSentence(
  tickets: readonly Ticket[],
  ref: (t: Ticket) => Piece,
  ctx: ListContext,
): Piece[] {
  const rows = activeTickets(tickets, ctx.runState);
  const running = rows.some((r) => r.phase === 'running');
  const known = rows.flatMap(({ ticket, phase }) =>
    ticket ? [{ ticket, phase }] : [],
  );
  const missing = rows.length - known.length;
  const details = listed(
    known.map(({ ticket, phase }) => {
      if (!running) return [ref(ticket)];
      if (phase === 'queued') return [ref(ticket), ' は順番待ち'];
      return [
        ref(ticket),
        ticket.state === 'closed'
          ? ' は Issue が閉じています'
          : ` は${stationNoun(ticket.stage, ticket.kind, ctx.kinds)}の段階`,
      ];
    }),
  );
  if (missing)
    details.push(`${details.length ? '、' : ''}一覧にない実行が ${missing} 件`);
  return [
    running
      ? `いま ${rows.length} 件を進めています`
      : `いま ${rows.length} 件が順番を待っています`,
    ...(details.length ? ['（', ...details, '）'] : []),
    '。',
  ];
}

/** 見出しの頭の「実装: 」のような段階の名前は、声に出すと不自然なので外す */
function spoken(t: Ticket, headline: string, ctx: ListContext): string {
  const stage = [
    stageLabel(t.stage),
    stationName(t.stage, t.kind, ctx.kinds),
    stationNoun(t.stage, t.kind, ctx.kinds),
  ];
  for (const name of stage) {
    const rest = /^[:：]\s*(.+)$/s.exec(
      headline.startsWith(name) ? headline.slice(name.length) : '',
    );
    if (rest?.[1]) return rest[1];
  }
  return headline;
}

/** 先に聞きたいのは、ホームの相談の列の先頭（カードに出ているもの）。列の並び方はここでは決めない */
function ownerSentences(
  rows: ListRow[],
  ref: (t: Ticket) => Piece,
  ctx: ListContext,
  head: Consultation | undefined,
): Piece[] {
  if (!rows.length) return [];
  const ticket = head?.tickets[0];
  const closed = ticket && ctx.closedPrOf?.(ticket);
  const headline =
    closed !== undefined
      ? closedPrHeadline({ number: closed })
      : ticket && ctx.askOf(ticket)?.headline;
  const which = ticket
    ? [
        ref(ticket),
        headline ? ` の『${spoken(ticket, headline, ctx)}』です。` : ' です。',
      ]
    : [];
  if (rows.length === 1)
    return which.length
      ? ['あなたの返事を待っているのは、', ...which]
      : ['あなたの返事を待っているのが 1 件あります。'];
  return [
    `あなたの返事を待っているのが ${rows.length} 件あります。`,
    ...(which.length ? ['先に聞きたいのは ', ...which] : []),
  ];
}

function stoppedSentence(
  rows: ListRow[],
  ref: (t: Ticket) => Piece,
  ctx: ListContext,
): Piece[] {
  return rows.length
    ? [
        `止まったままのものが ${rows.length} 件あります（`,
        ...listed(
          rows.map(({ ticket: t }) => [
            ref(t),
            ` は${stationNoun(t.stage, t.kind, ctx.kinds)}の段階`,
          ]),
        ),
        '）。',
      ]
    : [];
}

function doneSentence(rows: ListRow[], ref: (t: Ticket) => Piece): Piece[] {
  return rows.length
    ? [
        `今日は ${rows.length} 件終わりました（`,
        ...listed(rows.map((r) => [ref(r.ticket)])),
        '）。',
      ]
    : [];
}

/**
 * いまの状況の文。上から、月の上限に達していること、動いているもの、あなたの返事を待っているもの、止まったままのもの、今日終わったもの。空のところは言わない。
 * 件数は、ホームの上の帯と同じ数え方（組分けは buildTicketList）。先に聞きたい 1 件は、head（相談の列の先頭。カードに出ているもの）。
 * 何をしているかの言い方（実行の記録の 1 行）は、更新のたびに変わって、文が毎回変わるので、使わない。段階だけを言う
 */
export function briefingOf(
  tickets: readonly Ticket[],
  ctx: ListContext,
  head: Consultation | undefined,
  budgetNote = '',
): Briefing {
  const groups = buildTicketList(tickets, ctx);
  const running = ctx.runState.active.map((a) => a.ticket);
  const ref = refOf([...tickets.map((t) => t.id), ...running]);
  const waiting = rowsOfGroup(groups, 'owner');
  const done = doneTodayRows(groups, ctx.now);
  const sentences = [
    budgetNote === BUDGET_REACHED
      ? BUDGET_PIECES
      : budgetNote
        ? [budgetNote]
        : [],
    running.length ? activeSentence(tickets, ref, ctx) : [],
    ownerSentences(waiting, ref, ctx, head),
    stoppedSentence(stoppedRows(groups, ctx), ref, ctx),
    doneSentence(done, ref),
  ].flat();
  return segmentsOf(
    sentences.length ? [GREETING, ...sentences] : [EMPTY_BRIEFING],
  );
}
