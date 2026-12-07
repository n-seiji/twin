import { escapeHiddenChars } from '../shared/printable';
import { redact } from './redact';

/**
 * 分身（エージェント）が書いた文章を、公開リポジトリの PR と Issue のコメントに書く前の無害化。
 * エージェントは外から来る入力（Issue の本文、Web、リポジトリのファイル）を読むので、その文章は信頼できない。
 * 止めるもの:
 * - 秘密の値（redact）
 * - 通知（@ユーザー、@org/チーム）
 * - 画像（URL を読む側の GitHub のプロキシが取りに行く。URL にデータを載せて外へ出せる）と、生の HTML
 * - ほかの Issue・PR を閉じる、またはリンクする参照（closes #N、owner/repo#N）
 * - 同じリポジトリの github.com 以外のリンク（本文は書き換えず、URL を文字にして残す）
 * - アプリが読み戻す形（#### の見出し、番号つきの選択肢の行）を真似た行
 * コードブロックとインラインコードの中は、リンクや通知にならないので、そのまま残す
 * （アプリの読み戻しは行ごとなので、見出しと選択肢の行の無害化だけはコードの中にも効かせる）
 */

export const PR_TITLE_MAX = 120;
export const PR_BODY_MAX = 4000;

export interface ProseOptions {
  /** owner/repo。この repo の github.com へのリンクだけ、リンクのまま残す。無ければ全部文字にする */
  repo?: string;
  /** この実行で伏せる秘密の値（gh のトークンなど） */
  secrets?: string[];
  /** 文字数の上限（コードポイント）。切ったあとで、開いたままのコードブロックを閉じる */
  max?: number;
  /** 確認（escalation）のコメントに書く文。選択肢の行や、確認の項目の行を真似た行も止める */
  escalation?: boolean;
}

type Segment = { code: boolean; text: string };

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** ``` と ~~~ のブロック、インラインコードに分ける。分けた順に連結すると元の文字列に戻る */
function splitCode(text: string): Segment[] {
  const blocks: Segment[] = [];
  let open: { char: string; len: number } | undefined;
  let buf: string[] = [];
  const flush = (code: boolean) => {
    if (buf.length) blocks.push({ code, text: buf.join('') });
    buf = [];
  };
  for (const line of text.split(/(?<=\n)/)) {
    const m = FENCE.exec(line);
    if (!open) {
      if (m) {
        flush(false);
        open = { char: m[1]![0]!, len: m[1]!.length };
        buf.push(line);
      } else buf.push(line);
      continue;
    }
    buf.push(line);
    const close = new RegExp(`^ {0,3}\\${open.char}{${open.len},}\\s*$`);
    if (close.test(line)) {
      flush(true);
      open = undefined;
    }
  }
  flush(open !== undefined);
  // 文のところは、インラインコードで更に分ける
  return blocks.flatMap((b) => {
    if (b.code) return [b];
    const out: Segment[] = [];
    let last = 0;
    for (const m of b.text.matchAll(/(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g)) {
      if (m.index > last)
        out.push({ code: false, text: b.text.slice(last, m.index) });
      out.push({ code: true, text: m[0] });
      last = m.index + m[0].length;
    }
    if (last < b.text.length)
      out.push({ code: false, text: b.text.slice(last) });
    return out;
  });
}

const outsideCode = (text: string, fn: (t: string) => string): string =>
  splitCode(text)
    .map((s) => (s.code ? s.text : fn(s.text)))
    .join('');

const code = (t: string) => `\`${t.replace(/`/g, "'")}\``;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 同じリポジトリの github.com へのリンクか */
const sameRepoUrl = (url: string, repo?: string): boolean =>
  repo !== undefined &&
  new RegExp(
    `^https://github\\.com/${escapeRegExp(repo)}(?:[/?#]|$)`,
    'i',
  ).test(url);

const MENTION =
  /(^|[^\w`/.@-])@([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\/[A-Za-z0-9_-]+)?)/g;
const CLOSING_KEYWORD = String.raw`\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b[:\s]+`;
const CLOSING_REF = new RegExp(
  `${CLOSING_KEYWORD}((?:[\\w.-]+/[\\w.-]+)?#\\d+|https?://github\\.com/[\\w.-]+/[\\w.-]+/(?:issues|pull)/\\d+)`,
  'gi',
);
const CROSS_REPO_REF = /(?<![\w`/.-])[\w.-]+\/[\w.-]+#\d+/g;

/** 画像、リンク、自動リンク。同じ位置で試す順に並べる（先に書いたものが勝つ） */
const LINKS = new RegExp(
  [
    String.raw`!\[([^\]]*)\](?:\([^)]*\)|\[[^\]]*\])`,
    String.raw`\[([^\]]*)\]\(\s*<?([^\s)>]*)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)`,
    String.raw`\[([^\]]+)\]\[[^\]]*\]`,
    String.raw`<(https?://[^>\s]+)>`,
    String.raw`\b(https?://[^\s<>()\[\]\`]+|www\.[^\s<>()\[\]\`]+)`,
  ].join('|'),
  'gi',
);

function neutralizeLinks(text: string, repo?: string): string {
  return text
    .replace(/^ {0,3}\[[^\]]+\]:\s*\S.*$/gm, '')
    .replace(
      LINKS,
      (
        all,
        imageAlt: string | undefined,
        text: string | undefined,
        url: string | undefined,
        refText: string | undefined,
        autoUrl: string | undefined,
        bare: string | undefined,
      ) => {
        if (all.startsWith('!['))
          return imageAlt?.trim()
            ? `（画像は省きました: ${imageAlt.replace(/[[\]`]/g, '')}）`
            : '（画像は省きました）';
        if (refText !== undefined) return refText;
        if (text !== undefined) {
          const label = text.replace(/[[\]]/g, '');
          return sameRepoUrl(url ?? '', repo)
            ? `[${label}](${url})`
            : `${label}（${code(url ?? '')}）`;
        }
        const target = autoUrl ?? bare ?? '';
        // 文末の句読点は URL に含めない
        const trail = /[.,;:!?]+$/.exec(target)?.[0] ?? '';
        const url2 = trail ? target.slice(0, -trail.length) : target;
        return `${sameRepoUrl(url2, repo) ? url2 : code(url2)}${trail}`;
      },
    );
}

/** アプリが読み戻す確認の項目の行（prompts.ts の escalationComment と shared/escalation.ts） */
const FORGED_ITEM =
  /^(\s+)-(\s+(?:選ぶと|入力が必要|したかったこと|代わりにしたこと|操作なしで進めると|分身の文):)/;

function neutralizeLines(text: string, escalation: boolean): string {
  return text
    .split('\n')
    .map((line) => {
      // `#### 背景` などの節の見出しと、`### ゴール` の読み戻しを真似られないよう、4 つ以上の # は 1 つ増やす（見出しの見た目は残る）
      let l = line.replace(/^( {0,3})(#{4,5})(\s)/, '$1$2#$3');
      if (escalation) {
        l = l.replace(/^(\s*)(\d+)\.(\s)/, '$1$2)$3');
        l = l.replace(FORGED_ITEM, '$1・$2');
      }
      return l;
    })
    .join('\n');
}

/** コードの中でも、アプリの読み戻しが拾う形（コメント、折りたたみ、署名）を壊す */
const defuseInCode = (text: string): string =>
  text
    .replace(/<!--/g, '<\\!--')
    .replace(/<(\/?)(details|summary|sub)\b/gi, '<\\$1$2');

function closeFence(text: string): string {
  let open: { char: string; len: number } | undefined;
  for (const line of text.split('\n')) {
    const m = FENCE.exec(line);
    if (!open) {
      if (m) open = { char: m[1]![0]!, len: m[1]!.length };
    } else if (
      new RegExp(`^ {0,3}\\${open.char}{${open.len},}\\s*$`).test(line)
    )
      open = undefined;
  }
  return open ? `${text}\n${open.char.repeat(open.len)}` : text;
}

const clip = (text: string, max: number): string => {
  const chars = [...text];
  return chars.length > max ? chars.slice(0, max).join('') : text;
};

export function sanitizeProse(raw: string, o: ProseOptions = {}): string {
  let text = redact(String(raw), o.secrets)
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '    ');
  text = escapeHiddenChars(text);
  text = neutralizeLines(text, o.escalation ?? false);
  text = outsideCode(text, (t) =>
    t.replace(
      MENTION,
      (_m, pre: string, name: string) => `${pre}${code(`@${name}`)}`,
    ),
  );
  text = outsideCode(text, (t) =>
    t.replace(CLOSING_REF, (_m, ref: string) => code(ref)),
  );
  text = outsideCode(text, (t) => t.replace(CROSS_REPO_REF, (m) => code(m)));
  // 入れ子（リンクの中の画像など）は、1 回では片付かないことがある。変わらなくなるまで、3 回まで繰り返す
  for (let i = 0; i < 3; i++) {
    const next = outsideCode(text, (t) => neutralizeLinks(t, o.repo));
    if (next === text) break;
    text = next;
  }
  text = outsideCode(text, (t) => t.replace(/!\[/g, '！['));
  text = outsideCode(text, (t) => t.replace(/<(?=[A-Za-z/!?])/g, '&lt;'));
  text = splitCode(text)
    .map((s) => (s.code ? defuseInCode(s.text) : s.text))
    .join('');
  // 切るのは無害化のあと。無害化が済んだ文は、途中で切っても新しい仕掛けにならない（開いたままのコードブロックだけ閉じる）
  if (o.max !== undefined) text = closeFence(clip(text, o.max));
  return text.trim();
}

/** 1 行の題（PR のタイトルなど）。改行は空白にし、上限で切る */
export function sanitizeTitle(
  raw: string,
  o: Omit<ProseOptions, 'max'> & { max?: number } = {},
): string {
  return sanitizeProse(String(raw).replace(/\s*\n\s*/g, ' '), {
    ...o,
    max: o.max ?? PR_TITLE_MAX,
  })
    .replace(/\n/g, ' ')
    .trim();
}

/** 見出しや箇条書きの 1 行に入れる文（判断のコメントなど） */
export const sanitizeLine = (raw: string, o: ProseOptions = {}): string =>
  sanitizeProse(String(raw).replace(/\s*\n\s*/g, ' '), o).replace(/\n/g, ' ');
