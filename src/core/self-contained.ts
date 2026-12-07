import { isPlainValue } from '../shared/printable';

/**
 * 許可（仕様書 9.3.1）の対象にできる Bash の呼び出しは、「単純で、全文が見えて、それだけで完結する 1 つのコマンド」に限る。
 * 許可が固定するのはコマンドの文字列だけで、コマンドが実行時に何を読むか（ファイル、変数、別のコマンドの出力）は文字列の外で決まる。
 * そこで、禁止の一覧ではなく、狭い文法の許可の一覧で判定し、読めないもの・知らないものはすべて「完結していない」とする（閉じる側に倒す）。
 *
 * 文法:
 * - 全体が印字できる ASCII（0x20-0x7E）だけで、改行も無い 1 行。区切りは半角の空白だけ
 * - 引用符の外で使える文字は英数字と `_ @ % + = : , . / -` だけ。`; & | < > ( ) { } * ? [ ] ~ $ ` ! # \` は使えない
 * - 引用符の中は文字どおりに読むが、`$` ` \ は使えない（二重引用符の中は `!` も）
 * - 実行ファイルは `curl` `wget` `gh` を、引用符なしの名前そのもので書く（パスや別名は不可）
 * - 引数は、下の表にある旗だけ。知らない旗、`--`、旗の略記は不可。値を取る旗は、次の語を値にする（wget の長い旗は `=` も可）
 */

export const SELF_CONTAINED_PROGRAMS = ['curl', 'wget', 'gh'] as const;
export type SelfContainedProgram = (typeof SELF_CONTAINED_PROGRAMS)[number];

export type SelfContainedResult =
  | { ok: true; program: SelfContainedProgram }
  | { ok: false; reason: string };

const no = (reason: string): SelfContainedResult => ({ ok: false, reason });

interface Token {
  text: string;
  /** 引用符を 1 つでも含む */
  quoted: boolean;
}

const UNQUOTED = /^[A-Za-z0-9_@%+=:,./-]$/;
const PRINTABLE = /^[ -~]*$/;

function tokenize(command: string): Token[] | string {
  if (!PRINTABLE.test(command))
    return '印字できる ASCII 以外（改行、TAB、制御文字を含む）';
  const tokens: Token[] = [];
  let cur = '';
  let started = false;
  let quoted = false;
  let quote = '';
  for (const c of command) {
    if (quote) {
      if (c === quote) quote = '';
      // 一重引用符の中では $ ` \ は文字どおりだが、読む人が展開と取り違えるので、どちらの引用符の中でも使わせない
      else if ('$`\\'.includes(c) || (quote === '"' && c === '!'))
        return `引用符の中の ${c}`;
      else cur += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      started = true;
      quoted = true;
    } else if (c === ' ') {
      if (started) tokens.push({ text: cur, quoted });
      cur = '';
      started = false;
      quoted = false;
    } else if (UNQUOTED.test(c)) {
      cur += c;
      started = true;
    } else return `引用符の外の ${c}（シェルの構文になりうる）`;
  }
  if (quote) return '閉じていない引用符';
  if (started) tokens.push({ text: cur, quoted });
  return tokens;
}

const URL_ARG = /^https?:\/\/[^\s[\]{}]+$/;
const METHOD = /^[A-Za-z]{3,10}$/;

interface FlagSpec {
  /** 値を取らない旗（長い旗は `--` を除く名前、短い旗は 1 文字。短い旗は `-sSL` のようにまとめて書ける） */
  bare: { long: string[]; short: string };
  /** 値を取る旗 */
  value: { long: string[]; short: string };
  /** 長い旗の `--name=value` を許すか */
  equals: boolean;
  /** 値の検査。通らなければ理由を返す */
  check(flag: string, value: string): string | undefined;
}

/** curl / wget が値の中で読み込むファイルを指せる形（@ファイル、<ファイル）。値に @ があれば、ファイルを読む形かを区別せず断る */
const noFileForm = (flag: string, v: string) =>
  v.includes('@')
    ? `${flag} の値に @ がある（ファイルを読む形）`
    : (flag === '-F' || flag === '--form') && v.includes('<')
      ? `${flag} の値に < がある（ファイルを読む形）`
      : undefined;

const CURL: FlagSpec = {
  bare: {
    long: [
      'silent',
      'show-error',
      'location',
      'fail',
      'include',
      'head',
      'verbose',
    ],
    short: 'sSLfiIv',
  },
  value: {
    long: [
      'request',
      'header',
      'data',
      'data-raw',
      'data-ascii',
      'data-urlencode',
      'json',
      'form',
      'form-string',
      'user-agent',
      'max-time',
      'connect-timeout',
      'retry',
    ],
    short: 'XHdFAm',
  },
  equals: false,
  check(flag, v) {
    if ((flag === '-X' || flag === '--request') && !METHOD.test(v))
      return `${flag} の値が HTTP メソッドの形でない`;
    return noFileForm(flag, v);
  },
};

const WGET: FlagSpec = {
  bare: {
    long: ['quiet', 'no-verbose', 'server-response', 'spider'],
    short: 'qS',
  },
  value: {
    long: [
      'post-data',
      'body-data',
      'header',
      'method',
      'user-agent',
      'timeout',
      'tries',
    ],
    short: 'UTt',
  },
  equals: true,
  check: noFileForm,
};

/** curl と wget の引数。旗は表にあるものだけ、位置引数は URL 1 つだけ */
function checkFetcher(spec: FlagSpec, args: Token[]): string | undefined {
  let urls = 0;
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!.text;
    if (w.startsWith('--')) {
      const eq = w.indexOf('=');
      const name = eq === -1 ? w.slice(2) : w.slice(2, eq);
      if (spec.bare.long.includes(name) && eq === -1) continue;
      if (!spec.value.long.includes(name)) return `旗 ${w} は許可の一覧にない`;
      let v: string | undefined;
      if (eq !== -1) {
        if (!spec.equals) return `旗 ${w} の = 形式は使えない`;
        v = w.slice(eq + 1);
      } else v = args[++i]?.text;
      if (v === undefined) return `旗 --${name} に値が無い`;
      const bad = spec.check(`--${name}`, v);
      if (bad) return bad;
    } else if (w.startsWith('-')) {
      const flags = w.slice(1);
      if (flags && [...flags].every((f) => spec.bare.short.includes(f)))
        continue;
      if (flags.length === 1 && spec.value.short.includes(flags)) {
        const v = args[++i]?.text;
        if (v === undefined) return `旗 ${w} に値が無い`;
        const bad = spec.check(w, v);
        if (bad) return bad;
      } else return `旗 ${w} は許可の一覧にない`;
    } else if (URL_ARG.test(w)) urls++;
    else return `位置引数 ${w} が http(s) の URL でない`;
  }
  return urls === 1 ? undefined : 'URL が 1 つでない';
}

/** gh pr create で使える旗。ファイル、テンプレート、別リポジトリ、ブラウザを指す旗は表に無い */
const GH_VALUE = [
  'title',
  'body',
  'base',
  'head',
  'assignee',
  'label',
  'reviewer',
];
const GH_BARE = ['draft'];

function checkGhPrCreate(args: Token[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!.text;
    if (!w.startsWith('--')) return `位置引数 ${w} は使えない`;
    const eq = w.indexOf('=');
    const name = eq === -1 ? w.slice(2) : w.slice(2, eq);
    if (GH_BARE.includes(name)) {
      if (eq !== -1) return `旗 ${w} に値は付けられない`;
      continue;
    }
    if (!GH_VALUE.includes(name)) return `旗 ${w} は許可の一覧にない`;
    const v = eq === -1 ? args[++i]?.text : w.slice(eq + 1);
    if (v === undefined) return `旗 --${name} に値が無い`;
    if (name === 'head' && v.includes(':'))
      return '--head に : がある（別のフォークのブランチ）';
  }
  return undefined;
}

/** コマンド 1 つが、単純で完結しているか（上の文法に完全に合うときだけ ok） */
export function parseSelfContained(command: string): SelfContainedResult {
  const tokens = tokenize(command);
  if (typeof tokens === 'string') return no(tokens);
  const [head, ...args] = tokens;
  if (!head) return no('コマンドが空');
  if (head.quoted) return no('実行ファイルの名前に引用符がある');
  const program = SELF_CONTAINED_PROGRAMS.find((p) => p === head.text);
  if (!program)
    return no(`実行ファイル ${head.text} は curl・wget・gh のどれでもない`);
  const bad =
    program === 'curl'
      ? checkFetcher(CURL, args)
      : program === 'wget'
        ? checkFetcher(WGET, args)
        : args[0]?.text === 'pr' && args[1]?.text === 'create'
          ? checkGhPrCreate(args.slice(2))
          : 'gh pr create 以外';
  return bad ? no(bad) : { ok: true, program };
}

/** Bash の入力のうち、許可の対象にできるキー。ほかのキー（dangerouslyDisableSandbox など）が付いたものは許可しない */
const BASH_INPUT_KEYS = new Set(['command', 'description', 'timeout']);

/**
 * 許可の対象にできる呼び出しか。道具が Bash で、入力が単純な完結したコマンド 1 つ、入力のどの文字列も印字できる ASCII と改行だけ。
 * MCP の道具とそのほかの道具は、どんな入力でも対象にしない
 */
export function isGrantableCall(
  tool: string,
  input: Record<string, unknown> | undefined,
): boolean {
  if (tool !== 'Bash' || !input) return false;
  if (!Object.keys(input).every((k) => BASH_INPUT_KEYS.has(k))) return false;
  if (typeof input.command !== 'string') return false;
  if (input.description !== undefined && typeof input.description !== 'string')
    return false;
  if (input.timeout !== undefined && typeof input.timeout !== 'number')
    return false;
  return isPlainValue(input) && parseSelfContained(input.command).ok;
}
