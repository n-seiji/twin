import { escapeHiddenChars } from '../shared/printable';
import { redact } from './redact';

/**
 * 分身（エージェント）が書いた文章を、公開リポジトリの PR と Issue のコメントに書く前の無害化。
 * エージェントは外から来る入力（Issue の本文、Web、リポジトリのファイル）を読むので、その文章は信頼できない。
 *
 * 設計: 「どこが GitHub にとってコードか」を判定しない。判定が GitHub の Markdown パーサーと食い違うと、
 * コードだと思って残した所が実際には本文で、通知や画像になるため。代わりに、全体に同じ無害化をかける
 * （コードブロックとインラインコードの中も同じ。読みやすさのために残すが、中の文字は一部変わる）。
 *
 * 順序（途中で切らない）: 生の文を上限で切る → 秘密を伏せる → 無害化 → 開いたままのコードを閉じる。
 * 無害化のあとに切ることはしない（切り口に新しい仕掛けができるため）。無害化で文字が増えるので、出力は max を超えうる。
 *
 * 呼ぶ側も、出力を加工しない（文字を除く、足す、切る）。`@*x` から `*` を除くと通知になるなど、無害化の前提が崩れる。
 * 除く文字と長さの上限は、無害化の前（生の文）にかける。
 *
 * 止めるもの:
 * - 通知: `@` の直後が英数字なら、全角の `＠` にする（前に何があっても。メールアドレスと `@scope/pkg` も変わる）
 * - 画像: `![` の `!` を全角にする。Markdown の画像とリンクは、このリポジトリの github.com 以外は文字にする
 * - 生の HTML と文字参照: すべての `&` は `&amp;`、すべての `<` は `&lt;`（参照や HTML になるかを見分けない。コードの中の `&&` と `<` も変わる）
 * - リンクの定義（`[x]: URL`）と、リンクの形に戻れる `](`: 間に空白を入れて、定義も参照リンクも成り立たなくする
 * - URL: このリポジトリの github.com 以外は、`https[:]//` の形にして自動リンクを止める（文字としては読める）。
 *   GitHub は、scheme も host も無い `owner/repo/issues/N`（pull、discussions も）も参照にするので、`owner/repo／issues/N` にし、`github.com/` は `github[.]com/` にする
 * - ほかの Issue・PR を閉じる、またはリンクする参照: 閉じる語と参照のあいだに「→」を入れて閉じる語として働かなくする。
 *   `owner/repo#N` は `owner/repo＃N` にする
 * - アプリが読み戻す形（#### の見出し、確認の選択肢の行や項目の行）を真似た行
 */

export const PR_TITLE_MAX = 120;
export const PR_BODY_MAX = 4000;
/** GitHub の PR タイトルの上限は 256 文字。無害化で増えた分もここに収める */
const GITHUB_TITLE_LIMIT = 250;

export interface ProseOptions {
  /** owner/repo。この repo の github.com へのリンクだけ、リンクのまま残す。無ければ全部文字にする */
  repo?: string;
  /** この実行で伏せる秘密の値（gh のトークンなど） */
  secrets?: string[];
  /** 生の文の文字数の上限（コードポイント）。無害化の前に切る */
  max?: number;
  /** 確認（escalation）のコメントに書く文。選択肢の行や、確認の項目の行を真似た行も止める */
  escalation?: boolean;
}

/**
 * この repo の github.com のリンクか。パスの `.` `..` `//` `\` `@` とエンコードした `.` `/` `\` `@` を含むものは、
 * 解釈の違いで repo の外に出うるので、正規化せずに断る
 */
export function isSameRepoUrl(url: string, repo?: string): boolean {
  if (repo === undefined) return false;
  if (!/^[\w.~:/?#=&%+,;-]+$/.test(url)) return false;
  if (/%(?:2e|2f|5c|40|00)/i.test(url)) return false;
  const m =
    /^https:\/\/github\.com\/([^/?#]*)\/([^/?#]*)((?:\/[^/?#]+)*\/?)(?:[?#].*)?$/i.exec(
      url,
    );
  if (!m) return false;
  if (`${m[1]}/${m[2]}`.toLowerCase() !== repo.toLowerCase()) return false;
  const rest = m[3] ?? '';
  return !/(?:^|\/)\.{1,2}(?:\/|$)/.test(rest) && !rest.includes('//');
}

/** リンクでも HTML でも通知でもない所に、どこでもかける無害化。コードの中にも同じようにかかる */
const plain = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/!\[/g, '！[')
    .replace(/\]\(/g, '] (')
    .replace(/\]:/g, '] :')
    .replace(/@(?=[A-Za-z0-9])/g, '＠')
    .replace(/([\w.-]+\/[\w.-]+)#(?=\d)/g, '$1＃')
    // GitHub は、host の無い `owner/repo/issues/N`（pull、discussions も）も、その Issue へのリンクにする。repo と種類のあいだの / を全角にする
    .replace(
      /([\w.-]+\/[\w.-]+)\/(?=(?:issues|pulls?|discussions)\/\d)/gi,
      '$1／',
    )
    .replace(/\bgithub\.com\//gi, 'github[.]com/')
    // 自動リンクになる形（scheme://、www.）を、読めるまま自動リンクにならない形にする
    .replace(/\b(https?|ftp):\/\//gi, '$1[:]//')
    .replace(/\bwww\./gi, 'www[.]');

/**
 * 順に試す: Markdown の画像とリンク、`<URL>`、むき出しの URL。
 * 括弧が入れ子の宛先や、ラベルに [ ] を含むものは合わないが、合わなかった所は `plain`（`](` と URL を割る）が受ける
 */
const LINK = new RegExp(
  [
    String.raw`(!?)\[([^\[\]\n]*)\]\(\s*(<[^<>\n]*>|[^\s()<>]*)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)`,
    String.raw`<((?:https?|ftp)://[^>\s]+)>`,
    String.raw`(?<![\w])((?:(?:https?|ftp)://|www\.)[^\s<>()\[\]\`]+)`,
  ].join('|'),
  'gi',
);

/**
 * リンクと URL を組み直し、全体に plain をかける。残すリンク（この repo の github.com）は、plain の前に
 * 目印（制御文字。入力の制御文字は escapeHiddenChars で文字にしてあるので、衝突しない）に替えて守り、最後に戻す。
 * 全体に plain をかけるのは、`<` と次の URL のように、リンクの境目をまたぐ並びも見るため
 */
function neutralizeInline(text: string, repo?: string): string {
  const kept: string[] = [];
  const keep = (value: string) => `\u0000${kept.push(value) - 1}\u0000`;
  const rewritten = text.replace(
    LINK,
    (
      all,
      bang: string | undefined,
      label: string | undefined,
      dest: string | undefined,
      angle: string | undefined,
      bare: string | undefined,
    ) => {
      if (label !== undefined) {
        const url = (dest ?? '').replace(/^<|>$/g, '');
        const shown = label.replace(/[[\]\\]/g, '');
        if (bang)
          return shown.trim()
            ? `（画像は省きました: ${shown}）`
            : '（画像は省きました）';
        return isSameRepoUrl(url, repo)
          ? keep(`[${plain(shown)}](${url.replace(/&/g, '&amp;')})`)
          : `${shown}（${url}）`;
      }
      const target = angle ?? bare ?? all;
      // 文末の句読点は URL に含めない
      const trail = bare ? (/[.,;:!?]+$/.exec(target)?.[0] ?? '') : '';
      const url = trail ? target.slice(0, -trail.length) : target;
      return isSameRepoUrl(url, repo)
        ? `${keep(url.replace(/&/g, '&amp;'))}${trail}`
        : `${url}${trail}`;
    },
  );
  return plain(rewritten).replace(
    // eslint-disable-next-line no-control-regex
    /\u0000(\d+)\u0000/g,
    (_m, i: string) => kept[Number(i)]!,
  );
}

const CLOSING_KEYWORD = String.raw`\b(close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b`;
/** 参照の始まり: #N、GH-N、owner/repo#N、URL（<> でも）、Markdown のリンク */
const REFERENCE_START = String.raw`(?=<?https?://|\[|#\d|gh-\d|[\w.-]+/[\w.-]+#\d)`;
const CLOSING_REF = new RegExp(
  `${CLOSING_KEYWORD}[\\s:*_~\`"'>(-]*${REFERENCE_START}`,
  'gi',
);

/** 「Closes #N」を「Closes → #N」にする。GitHub は閉じる語の直後の参照だけを見るので、語として働かなくなる */
const breakClosers = (text: string): string =>
  text.replace(CLOSING_REF, (_m, kw: string) => `${kw} → `);

/** アプリが読み戻す確認の項目の行（prompts.ts の escalationComment と shared/escalation.ts） */
const FORGED_ITEM =
  /^(\s+)-(\s+(?:選ぶと|入力が必要|したかったこと|代わりにしたこと|操作なしで進めると|分身の文):)/;

function neutralizeLines(text: string, escalation: boolean): string {
  return text
    .split('\n')
    .map((line) => {
      // `#### 背景` などの節の見出しの読み戻しを真似られないよう、4 つ以上の # は 1 つ増やす（見出しの見た目は残る）
      let l = line.replace(/^( {0,3})(#{4,5})(\s)/, '$1$2#$3');
      if (escalation) {
        l = l.replace(/^(\s*)(\d+)\.(\s)/, '$1$2)$3');
        l = l.replace(FORGED_ITEM, '$1・$2');
      }
      return l;
    })
    .join('\n');
}

/** GitHub が図や地図として描く言語は、コードのまま見せる（描く側が外へ出る仕掛けを持ちうる） */
const RENDERED_LANGS =
  /^( {0,3}(?:`{3,}|~{3,})\s*)(mermaid|geojson|topojson|stl)\b/gim;

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
/** 開くフェンスか。バッククォートのフェンスは、情報の文字列にバッククォートを含められない */
function fenceOpen(line: string): { char: string; len: number } | undefined {
  const m = FENCE.exec(line);
  if (!m) return undefined;
  if (m[1]![0] === '`' && m[2]!.includes('`')) return undefined;
  return { char: m[1]![0]!, len: m[1]!.length };
}
const fenceCloses = (line: string, open: { char: string; len: number }) =>
  new RegExp(`^ {0,3}\\${open.char}{${open.len},}\\s*$`).test(line);

/** 段落の中の、閉じていないインラインコードを閉じる（あとに続く文をコードに巻き込まない） */
function closeInline(paragraph: string): string {
  let open: number | undefined;
  for (const m of paragraph.matchAll(/`+/g)) {
    if (open === undefined) open = m[0].length;
    else if (m[0].length === open) open = undefined;
  }
  return open === undefined ? paragraph : `${paragraph} ${'`'.repeat(open)}`;
}

/** 閉じていないコードブロックとインラインコードを閉じる。読みやすさのためで、無害化はこれに頼らない */
function closeCode(text: string): string {
  const out: string[] = [];
  let para: string[] = [];
  let open: { char: string; len: number } | undefined;
  const flush = () => {
    if (para.length) out.push(closeInline(para.join('\n')));
    para = [];
  };
  for (const line of text.split('\n')) {
    if (open) {
      out.push(line);
      if (fenceCloses(line, open)) open = undefined;
    } else if (fenceOpen(line)) {
      flush();
      open = fenceOpen(line);
      out.push(line);
    } else if (line.trim() === '') {
      flush();
      out.push(line);
    } else para.push(line);
  }
  flush();
  return open
    ? `${out.join('\n')}\n${open.char.repeat(open.len)}`
    : out.join('\n');
}

const clip = (text: string, max: number): string => {
  const chars = [...text];
  return chars.length > max ? chars.slice(0, max).join('') : text;
};

export function sanitizeProse(raw: string, o: ProseOptions = {}): string {
  let text = String(raw).replace(/\r\n?/g, '\n').replace(/\t/g, '    ');
  // 秘密を先に伏せてから切る（切り口で秘密の形が崩れ、伏せられなくなるのを避ける）。切ったあとにもう一度かける
  text = redact(text, o.secrets);
  if (o.max !== undefined) text = redact(clip(text, o.max), o.secrets);
  text = escapeHiddenChars(text);
  text = text.replace(RENDERED_LANGS, '$1text');
  text = breakClosers(text);
  text = neutralizeInline(text, o.repo);
  // リンクを組み直したあとにもう一度（`fixes [#12](同じ repo の URL)` のように、組み直しで現れる形がある）
  text = breakClosers(text);
  text = neutralizeLines(text, o.escalation ?? false);
  return closeCode(text).trim();
}

/** 1 行の題（PR のタイトルなど）。改行は空白にし、上限で切る。無害化で長くなったら、GitHub の上限に収まるまで元の文を短くする */
export function sanitizeTitle(
  raw: string,
  o: Omit<ProseOptions, 'max'> & { max?: number } = {},
): string {
  const oneLine = String(raw).replace(/\s*\n\s*/g, ' ');
  let max = o.max ?? PR_TITLE_MAX;
  for (;;) {
    const out = sanitizeProse(oneLine, { ...o, max })
      .replace(/\n/g, ' ')
      .trim();
    if ([...out].length <= GITHUB_TITLE_LIMIT || max <= 10) return out;
    max = Math.floor(max / 2);
  }
}

/** 見出しや箇条書きの 1 行に入れる文（判断のコメントなど） */
export const sanitizeLine = (raw: string, o: ProseOptions = {}): string =>
  sanitizeProse(String(raw).replace(/\s*\n\s*/g, ' '), o).replace(/\n/g, ' ');
