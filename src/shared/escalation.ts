import { describeBlocked } from './blocked';
import { parseOperationLines, type OperationSummary } from './operations';
import { HEADLINE_MAX, type TicketAsk, type TicketComment } from './types';

/**
 * 分身が出した確認コメント（core/prompts.ts の escalationComment）を、読める形に読み戻す。Node にも DOM にも依存しない。
 * 画面と、ホームの見出しを返す core の両方が使う
 */

export interface Escalation {
  /** 何を聞かれているか（1 行）。古いコメントは質問の最初の 1 文から作る */
  headline: string;
  background: string;
  question: string;
  options: {
    number: number;
    text: string;
    consequence: string;
    recommended: boolean;
    /** おすすめが分身の報告に基づくとき 'twin'（コメントの「（分身のおすすめ）」） */
    recommendedBy?: 'twin';
    /** 本人に手を動かしてもらい、結果を貼ってもらう案。inputHint は何を貼るか */
    needsInput: boolean;
    inputHint?: string;
  }[];
  recommendedReason: string;
  lookAt: { title: string; url: string }[];
  /**
   * 分身が止めた操作、または先に許可を求めた操作。summary は 1 文の説明（古いコメントでは固定の見出し）。
   * operations は照合用の控え（道具、宛先、入力の長さと SHA-256。コマンドの文字は無い）。
   * 古いコメントは控えの代わりに生のコマンドが入っていて、command にそれが入る（operations は無い）
   */
  blocked?: {
    summary: string;
    command: string;
    operations?: OperationSummary[];
  };
  /** 相談の前の検討（R-28）での、視点ごとの要約。無い相談もある */
  perspectives?: { role: string; summary: string }[];
  /** 「## 背景」などの見出しを持つ、いまの形のコメントか（古い形式や手書きの確認は false） */
  structured: boolean;
  /** 分身の説明。止めた操作ごとに、何をしたかったか・代わりにしたこと・（要るなら）無しで進めると何が起きるか。古いコメントには無い */
  explanations?: {
    action: string;
    purpose: string;
    instead: string;
    without?: string;
    /** 分身が自分で書いた確認の文。この文の選択肢は使われない（説明としてだけ見せる） */
    note?: string;
  }[];
}

const SECTION =
  /^#### (背景|質問|分身の説明|選択肢|推奨の理由|事前の検討|見てほしいもの)\s*$/;
const OPTION = /^(\d+)\.\s+(.*)$/;
const CONSEQUENCE = /^\s+-\s+選ぶと:\s*(.*)$/;
const INPUT_NEEDED = /^\s+-\s+入力が必要:\s*(.*)$/;
const HEADLINE = /^\*\*(.+)\*\*$/;
const LINK = /^- \[(.*)\]\((\S+)\)$/;
const PERSPECTIVE = /^- ([^:]+):\s*(.+)$/;
const EXPLAIN_ITEM = /^- (.+)$/;
const EXPLAIN_FIELD =
  /^\s+-\s+(したかったこと|代わりにしたこと|操作なしで進めると|分身の文):\s*(.*)$/;
/** 分身の説明の末尾の 1 行（prompts.ts が書く）。目的と理由はプログラムが確かめていない、と伝える */
export const EXPLAIN_CAVEAT =
  '目的と理由は分身が書いた文で、アプリは確かめていません';
const RECOMMENDED = '（推奨）';
const TWIN_RECOMMENDED = '（分身のおすすめ）';

/** おすすめを出すときの言葉。分身の報告に基づくものは、プログラムのおすすめと区別して「分身のおすすめ」と言う */
export function recommendWords(by?: 'twin'): { tag: string; reason: string } {
  return by === 'twin'
    ? { tag: '分身のおすすめ', reason: '分身のおすすめの理由' }
    : { tag: 'おすすめ', reason: 'おすすめの理由' };
}

/** 選択肢の行の末尾の印を読む */
function readRecommended(label: string): {
  text: string;
  recommended: boolean;
  recommendedBy?: 'twin';
} {
  const twin = label.includes(TWIN_RECOMMENDED);
  return {
    text: label.replace(TWIN_RECOMMENDED, '').replace(RECOMMENDED, '').trim(),
    recommended: twin || label.includes(RECOMMENDED),
    ...(twin ? { recommendedBy: 'twin' as const } : {}),
  };
}

// prompts.ts の detailsBlock が書く形。コマンドの中の </details> と <!-- は書くときに <\\ と <\\! に変えてある
const DETAILS =
  /<details><summary>(.*?)<\/summary>\s*(~{4,})\n([\s\S]*?)\n\2\s*<\/details>/;
const unescapeDetails = (t: string) =>
  t.replace(/<\\(\/?)details/gi, '<$1details').replace(/<\\!--/g, '<!--');
const LEGACY_SUMMARY = '止めた操作の詳細（コマンド）';

/** 止めた操作の 1 文の説明。古いコメントは見出しが固定の文なので、コマンドと種類（escalation の印の reason）から作り直す */
export function blockedSentence(
  blocked: NonNullable<Escalation['blocked']>,
  kind?: string,
): string {
  return blocked.summary === LEGACY_SUMMARY
    ? describeBlocked(blocked.command, kind)
    : blocked.summary;
}

/**
 * 公開の場に書くとき、文の `&` と `<` は文字参照にしている（core/public-text.ts）。アプリで読むときは元の文字に戻す。
 * 選択肢の文面は戻さない: 返信の読み取りが、記録した文面（書いたときのまま）と突き合わせるため
 */
const readable = (text: string): string =>
  text.replace(/&lt;/g, '<').replace(/&amp;/g, '&');

export function parseEscalation(body: string): Escalation {
  const stripped = body
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<sub>[\s\S]*?<\/sub>/g, '');
  const details = DETAILS.exec(stripped);
  const lines = stripped
    .replace(/<details>[\s\S]*?<\/details>/g, '')
    .split('\n')
    .filter(
      (l) =>
        !l.startsWith('返信で番号か方針を') &&
        !l.startsWith('アプリで答えると、続きから進みます'),
    );

  const sections: Record<string, string[]> = {};
  const preamble: string[] = [];
  let current: string[] | undefined;
  for (const line of lines) {
    const m = SECTION.exec(line);
    if (m) current = sections[m[1]!] = [];
    else (current ?? preamble).push(line);
  }
  const text = (name: string) => (sections[name] ?? []).join('\n').trim();

  const options: Escalation['options'] = [];
  const structured = Object.keys(sections).length > 0;
  const legacy = structured ? undefined : parseLegacy(lines);
  for (const line of structured ? (sections['選択肢'] ?? []) : []) {
    const o = OPTION.exec(line);
    if (o) {
      const label = o[2]!.trim();
      options.push({
        number: Number(o[1]),
        ...readRecommended(label),
        consequence: '',
        needsInput: false,
      });
      continue;
    }
    const c = CONSEQUENCE.exec(line);
    if (c && options.length)
      options.at(-1)!.consequence = readable(c[1]!.trim());
    const input = INPUT_NEEDED.exec(line);
    if (input && options.length) {
      options.at(-1)!.needsInput = true;
      options.at(-1)!.inputHint = input[1]!.trim();
    }
  }

  const lookAt = (sections['見てほしいもの'] ?? []).flatMap((l) => {
    const m = LINK.exec(l.trim());
    return m ? [{ title: m[1]!, url: m[2]! }] : [];
  });

  const perspectives = (sections['事前の検討'] ?? []).flatMap((l) => {
    const m = PERSPECTIVE.exec(l.trim());
    return m ? [{ role: m[1]!.trim(), summary: m[2]!.trim() }] : [];
  });

  const explanations: NonNullable<Escalation['explanations']> = [];
  for (const line of sections['分身の説明'] ?? []) {
    const f = EXPLAIN_FIELD.exec(line);
    const last = explanations.at(-1);
    if (f && last) {
      if (f[1] === 'したかったこと') last.purpose = f[2]!.trim();
      else if (f[1] === '代わりにしたこと')
        last.instead = f[2]!.trim() === 'なし' ? '' : f[2]!.trim();
      else if (f[1] === '分身の文') last.note = f[2]!.trim();
      else last.without = f[2]!.trim();
      continue;
    }
    const item = EXPLAIN_ITEM.exec(line);
    if (item)
      explanations.push({ action: item[1]!.trim(), purpose: '', instead: '' });
  }

  if (legacy) options.push(...legacy.options);

  const question = legacy ? legacy.question : text('質問');
  const written = preamble
    .map((l) => HEADLINE.exec(l.trim())?.[1])
    .find((h) => h !== undefined);
  return {
    headline: readable(written?.trim() || headlineFromQuestion(question)),
    background: readable(text('背景')),
    question: readable(question),
    options,
    recommendedReason: readable(text('推奨の理由')),
    lookAt,
    ...(perspectives.length ? { perspectives } : {}),
    ...(explanations.some((x) => x.purpose || x.note)
      ? { explanations: explanations.filter((x) => x.purpose || x.note) }
      : {}),
    blocked: details
      ? {
          summary: unescapeDetails(details[1]!),
          command: unescapeDetails(details[3]!),
          ...operationsOf(unescapeDetails(details[3]!)),
        }
      : undefined,
    structured,
  };
}

const operationsOf = (body: string) => {
  const operations = parseOperationLines(body);
  return operations ? { operations } : {};
};

/** 見出しの無い古いコメント: 質問の最初の 1 文を、30 文字で切る */
function headlineFromQuestion(question: string): string {
  const first = /^[^。？?！!\n]*[。？?！!]?/.exec(question.trim())?.[0] ?? '';
  const chars = [...first.replace(/[`*]/g, '').trim()];
  return chars.length > HEADLINE_MAX
    ? `${chars.slice(0, HEADLINE_MAX).join('')}…`
    : chars.join('');
}

/** いま答えるべき相談の見出しとおすすめ。相談が無ければ undefined */
export function escalationAsk(
  comments: TicketComment[],
): TicketAsk | undefined {
  const c = currentEscalation(comments);
  if (!c) return undefined;
  const { headline, options } = parseEscalation(c.body);
  const recommended = options.find((o) => o.recommended);
  return {
    headline,
    recommended: recommended?.text,
    ...(recommended?.recommendedBy
      ? { recommendedBy: recommended.recommendedBy }
      : {}),
    reason: c.marker?.attrs.reason,
  };
}

/** いま答えるべき相談の見出し */
export const escalationHeadline = (
  comments: TicketComment[],
): string | undefined => escalationAsk(comments)?.headline || undefined;

const LEGACY_HEADING = /^#{1,4}\s*判断をお願いします\s*$/;

/** 見出しの無い古い形式や手書きの確認。末尾の番号付きの行を選択肢、その前の文を質問とみなす。番号付きの行が無ければ読まない */
function parseLegacy(
  lines: string[],
): { question: string; options: Escalation['options'] } | undefined {
  const rows = lines.filter((l) => !LEGACY_HEADING.test(l));
  while (rows.length && !rows.at(-1)!.trim()) rows.pop();
  let start = rows.length;
  while (start > 0 && OPTION.test(rows[start - 1]!.trim())) start--;
  if (start === rows.length) return undefined;
  const options = rows.slice(start).map((l) => {
    const o = OPTION.exec(l.trim())!;
    const label = o[2]!.trim();
    return {
      number: Number(o[1]),
      ...readRecommended(label),
      consequence: '',
      needsInput: false,
    };
  });
  return { question: rows.slice(0, start).join('\n').trim(), options };
}

/** いま答えるべき確認。目印が付いた最後のコメント（無ければ undefined） */
export function currentEscalation(
  comments: TicketComment[],
): TicketComment | undefined {
  return comments.findLast((c) => c.marker?.kind === 'escalation');
}

/** マージの相談の背景の書き出し（人が見るべきとき）。このあとに、先頭の理由が続く。core が書き、画面が古い相談の重複を見分けるのに使う */
export const HUMAN_NEEDED_LEAD = '分身は、人が見たほうがよいと判断しました。';
