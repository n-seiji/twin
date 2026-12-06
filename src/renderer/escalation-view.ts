import type { TicketComment } from '../shared/types';

/** 分身が出した確認コメント（prompts.ts の escalationComment）を、画面で出せる形に読み戻す。Node に依存しない */

export interface Escalation {
  background: string;
  question: string;
  options: {
    number: number;
    text: string;
    consequence: string;
    recommended: boolean;
  }[];
  recommendedReason: string;
  lookAt: { title: string; url: string }[];
}

const SECTION = /^#### (背景|質問|選択肢|推奨の理由|見てほしいもの)\s*$/;
const OPTION = /^(\d+)\.\s+(.*)$/;
const CONSEQUENCE = /^\s+-\s+選ぶと:\s*(.*)$/;
const LINK = /^- \[(.*)\]\((\S+)\)$/;
const RECOMMENDED = '（推奨）';

export function parseEscalation(body: string): Escalation {
  const lines = body
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<sub>[\s\S]*?<\/sub>/g, '')
    .replace(/<details>[\s\S]*?<\/details>/g, '')
    .split('\n')
    .filter((l) => !l.startsWith('返信で番号か方針を'));

  const sections: Record<string, string[]> = {};
  let current: string[] | undefined;
  for (const line of lines) {
    const m = SECTION.exec(line);
    if (m) current = sections[m[1]!] = [];
    else current?.push(line);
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
      });
      continue;
    }
    const c = CONSEQUENCE.exec(line);
    if (c && options.length) options.at(-1)!.consequence = c[1]!.trim();
  }

  const lookAt = (sections['見てほしいもの'] ?? []).flatMap((l) => {
    const m = LINK.exec(l.trim());
    return m ? [{ title: m[1]!, url: m[2]! }] : [];
  });

  if (legacy) options.push(...legacy.options);

  return {
    background: text('背景'),
    question: legacy ? legacy.question : text('質問'),
    options,
    recommendedReason: text('推奨の理由'),
    lookAt,
  };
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
