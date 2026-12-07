import {
  blockedSentence,
  currentEscalation,
  escalationHeadline,
  parseEscalation,
  type Escalation,
} from '../shared/escalation';
import { PERMIT_SUBMIT_LABEL, isPermitOption } from '../shared/permit';
import type { PullRequest } from '../shared/types';

export {
  isPermitOption,
  blockedSentence,
  currentEscalation,
  escalationHeadline,
  parseEscalation,
  type Escalation,
};

/** 見てほしいものの表示名。PR の URL なら「#番号 タイトル」にして、何を開くかが分かるようにする */
export function lookAtTitle(
  l: { title: string; url: string },
  prs: Pick<PullRequest, 'number' | 'title' | 'url'>[],
): string {
  const pr = prs.find((p) => p.url === l.url);
  return pr ? `#${pr.number} ${pr.title}` : l.title;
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

/** 送れなかったときの文。返答は Issue に書けていないので、そのまま送り直せる */
export const sendFailure = (error: string): string =>
  `送れませんでした: ${error}`;

/** 1 件の説明の行（画面とまとめた相談の両方が使う） */
export function explanationRows(
  x: NonNullable<Escalation['explanations']>[number],
): string[] {
  if (x.note) return [`分身の文: ${x.note}`];
  return [
    `したかったこと: ${x.purpose}`,
    // 報告があるときだけ（古いコメントは「なし」と書いてある）
    ...(x.instead ? [`代わりにしたこと: ${x.instead}`] : []),
    ...(x.without ? [`操作なしで進めると: ${x.without}`] : []),
  ];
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
  // 許可の返答は、選択肢の行だけ（補足も貼った文字も付けない。許可するのは見せた操作だけ）
  if (isPermitOption(selected)) return `${selected.number}. ${selected.text}`;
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
  if (selected && isPermitOption(selected)) return PERMIT_SUBMIT_LABEL;
  if (selected) return `${selected.number} を選んで送る`;
  return extra.trim() ? '方針を送る' : '選んで送る';
}

/** 「方針を書いて指示する」のように、書かないと意味が伝わらない選択肢 */
export const needsFreeText = (o: Option): boolean => /方針.*指示/.test(o.text);

/**
 * ホームの相談の画面では答えられない選択肢（貼る欄が要る、方針や直してほしい点を書く）。
 * 書く欄がホームには無いので、チケットを開いて答えてもらう
 */
export const needsTicketScreen = (o: Option): boolean =>
  o.needsInput || needsFreeText(o) || /書く/.test(o.text);
