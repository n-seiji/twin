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
  for (const line of sections['選択肢'] ?? []) {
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

  return {
    background: text('背景'),
    question: text('質問'),
    options,
    recommendedReason: text('推奨の理由'),
    lookAt,
  };
}
