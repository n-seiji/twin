/** 分身が出した確認コメント（prompts.ts の escalationComment）を、画面で出せる形に読み戻す。Node に依存しない */

export interface Escalation {
  question: string;
  options: { number: number; text: string; recommended: boolean }[];
}

const OPTION = /^(\d+)\.\s+(.*)$/;
const RECOMMENDED = '（推奨）';

export function parseEscalation(body: string): Escalation {
  const lines = body
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<sub>[\s\S]*?<\/sub>/g, '')
    .split('\n');
  const first = lines.findIndex((l) => l.trim() !== '');
  if (first >= 0 && lines[first]!.startsWith('###')) lines.splice(first, 1);
  while (lines.length && (lines.at(-1)!.trim() === '' || lines.at(-1)!.startsWith('返信で番号か方針を'))) lines.pop();

  // 選択肢は末尾の連続した番号付きの行だけ。要約に番号付きの箇条書きがあっても巻き込まない
  const options: Escalation['options'] = [];
  while (lines.length) {
    const m = OPTION.exec(lines.at(-1)!);
    if (!m) break;
    const text = m[2]!.trim();
    options.unshift({ number: Number(m[1]), text: text.replace(RECOMMENDED, '').trim(), recommended: text.includes(RECOMMENDED) });
    lines.pop();
  }
  return { question: lines.join('\n').trim(), options };
}
