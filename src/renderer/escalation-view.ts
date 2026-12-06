import { describeBlocked } from '../shared/blocked';
import {
  HEADLINE_MAX,
  type PullRequest,
  type TicketComment,
} from '../shared/types';

/** 分身が出した確認コメント（prompts.ts の escalationComment）を、画面で出せる形に読み戻す。Node に依存しない */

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
    /** 本人に手を動かしてもらい、結果を貼ってもらう案。inputHint は何を貼るか */
    needsInput: boolean;
    inputHint?: string;
  }[];
  recommendedReason: string;
  lookAt: { title: string; url: string }[];
  /** 分身が止めた操作。summary は 1 文の説明（古いコメントでは固定の見出し）、command は生のコマンド */
  blocked?: { summary: string; command: string };
}

const SECTION = /^#### (背景|質問|選択肢|推奨の理由|見てほしいもの)\s*$/;
const OPTION = /^(\d+)\.\s+(.*)$/;
const CONSEQUENCE = /^\s+-\s+選ぶと:\s*(.*)$/;
const INPUT_NEEDED = /^\s+-\s+入力が必要:\s*(.*)$/;
const HEADLINE = /^\*\*(.+)\*\*$/;
const LINK = /^- \[(.*)\]\((\S+)\)$/;
const RECOMMENDED = '（推奨）';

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

export function parseEscalation(body: string): Escalation {
  const stripped = body
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<sub>[\s\S]*?<\/sub>/g, '');
  const details = DETAILS.exec(stripped);
  const lines = stripped
    .replace(/<details>[\s\S]*?<\/details>/g, '')
    .split('\n')
    .filter((l) => !l.startsWith('返信で番号か方針を'));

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
        text: label.replace(RECOMMENDED, '').trim(),
        consequence: '',
        recommended: label.includes(RECOMMENDED),
        needsInput: false,
      });
      continue;
    }
    const c = CONSEQUENCE.exec(line);
    if (c && options.length) options.at(-1)!.consequence = c[1]!.trim();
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

  if (legacy) options.push(...legacy.options);

  const question = legacy ? legacy.question : text('質問');
  const written = preamble
    .map((l) => HEADLINE.exec(l.trim())?.[1])
    .find((h) => h !== undefined);
  return {
    headline: written?.trim() || headlineFromQuestion(question),
    background: text('背景'),
    question,
    options,
    recommendedReason: text('推奨の理由'),
    lookAt,
    blocked: details
      ? {
          summary: unescapeDetails(details[1]!),
          command: unescapeDetails(details[3]!),
        }
      : undefined,
  };
}

/** 見出しの無い古いコメント: 質問の最初の 1 文を、30 文字で切る */
function headlineFromQuestion(question: string): string {
  const first = /^[^。？?！!\n]*[。？?！!]?/.exec(question.trim())?.[0] ?? '';
  const chars = [...first.replace(/[`*]/g, '').trim()];
  return chars.length > HEADLINE_MAX
    ? `${chars.slice(0, HEADLINE_MAX).join('')}…`
    : chars.join('');
}

/** いま答えるべき相談の見出し。ボードのカードに出す */
export function escalationHeadline(
  comments: TicketComment[],
): string | undefined {
  const c = currentEscalation(comments);
  return c ? parseEscalation(c.body).headline || undefined : undefined;
}

/** 見てほしいものの表示名。PR の URL なら「#番号 タイトル」にして、何を開くかが分かるようにする */
export function lookAtTitle(
  l: { title: string; url: string },
  prs: Pick<PullRequest, 'number' | 'title' | 'url'>[],
): string {
  const pr = prs.find((p) => p.url === l.url);
  return pr ? `#${pr.number} ${pr.title}` : l.title;
}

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
      text: label.replace(RECOMMENDED, '').trim(),
      consequence: '',
      recommended: label.includes(RECOMMENDED),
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

/** アプリから開けるのは https://github.com の URL だけ。他は文字として見せる */
export function isOpenableUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'github.com';
  } catch {
    return false;
  }
}

const POSTED_BUT_NOT_STARTED = '返答は書きました';

/** 送信の失敗のあとの扱い。返答がもう Issue に書かれているなら、二重に書かせないよう再送を許さない */
export function sendFailure(error: string): {
  message: string;
  canRetry: boolean;
} {
  return error.includes(POSTED_BUT_NOT_STARTED)
    ? { message: error, canRetry: false }
    : { message: `送れませんでした: ${error}`, canRetry: true };
}

type Option = Escalation['options'][number];

/** 貼った文字を囲むコードの囲み。貼った文字の中の ``` より長くして、囲みを閉じさせない */
function fenced(text: string): string {
  const longest = Math.max(
    0,
    ...(text.match(/`+/g) ?? []).map((m) => m.length),
  );
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${text}\n${fence}`;
}

/** 送る返答。選んだ選択肢の行に、補足と、貼った文字（コードの囲み）を続ける。選んでいなければ、書いた方針だけ */
export function answerText(
  selected: Option | undefined,
  extra: string,
  pasted = '',
): string {
  const note = extra.trim();
  if (!selected) return note;
  const input = selected.needsInput ? pasted.trim() : '';
  const head = `${selected.number}. ${selected.text}`;
  return [note ? `${head}\n${note}` : head, input ? fenced(input) : '']
    .filter(Boolean)
    .join('\n\n');
}

/** 送れない理由。送れるなら undefined。押せない理由が、ボタンの横で分かるようにする */
export function sendBlocker(
  selected: Option | undefined,
  extra: string,
  pasted: string,
): string | undefined {
  if (!selected)
    return extra.trim() ? undefined : '選択肢を選ぶか、方針を書くと送れます';
  if (needsFreeText(selected) && !extra.trim()) return '方針を書くと送れます';
  if (selected.needsInput && !pasted.trim())
    return `「${selected.inputHint}」を貼ると送れます`;
  return undefined;
}

/** 送るボタンの名前。何を送るかが、押す前に分かるようにする */
export function submitLabel(
  selected: Option | undefined,
  extra: string,
): string {
  if (selected) return `${selected.number} を選んで送る`;
  return extra.trim() ? '方針を送る' : '選んで送る';
}

/** 「方針を書いて指示する」のように、書かないと意味が伝わらない選択肢 */
export const needsFreeText = (o: Option): boolean => /方針.*指示/.test(o.text);
