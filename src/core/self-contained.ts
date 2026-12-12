import { isPlainValue } from '../shared/printable';

/**
 * 許可（仕様書 9.3.1）の対象にできる Bash の呼び出しは、「単純で、全文が見えて、固定した 1 つのコマンド」に限る。
 * 許可が固定するのは、コマンドの文字列と（そこに書いた）実行ファイルの絶対パスだけで、コマンドが実行時に何を読むか
 * （ファイル、変数、別のコマンドの出力）と、通信の経路・相手のサーバーは、文字列の外で決まる。
 * そこで、禁止の一覧ではなく、狭い文法の許可の一覧で判定し、読めないもの・知らないものはすべて対象にしない（閉じる側に倒す）。
 *
 * 実行ファイルを `/usr/bin/curl` に固定するのは、`curl` と書くと PATH で決まり、PATH の前方にある mise の shims が、
 * ワークスペースの `mise.toml` で差し替わりうるため（src/core/env.ts の augmentedPath。macOS に wget は無く、gh は mise の shims 経由で同じ問題がある）。
 *
 * 文法:
 * - 全体が印字できる ASCII（0x20-0x7E）だけで、改行も無い 1 行。区切りは半角の空白だけ
 * - 引用符の外で使える文字は英数字と `_ @ % + = : , . / -` だけ。`; & | < > ( ) { } * ? [ ] ~ $ ` ! # \` は使えない
 * - 引用符の中は文字どおりに読むが、`$` ` \ は使えない（二重引用符の中は `!` も）
 * - 実行ファイルは、引用符なしの `/usr/bin/curl` そのもの（`curl` だけ、別のパス、別名は不可）
 * - 引数は、下の表にある旗だけ。知らない旗、`--`、旗の略記は不可。値を取る旗は、次の語を値にする
 * - 旗の値に `://` があるものと、`=` で始まるもの（zsh の `=cmd` 展開）は不可。位置引数は http(s) の URL がちょうど 1 つ
 */

/** 許可の対象にできる実行ファイル。名前だけ（PATH で決まる）では対象にしない */
export const SELF_CONTAINED_PROGRAM = '/usr/bin/curl';

export type SelfContainedResult =
  | { ok: true; program: typeof SELF_CONTAINED_PROGRAM; url: string }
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
const HOST_HEADER = /^\s*host\s*[:;]/i;

/** curl が値の中で読み込むファイルを指せる形（@ファイル、<ファイル）。値に @ があれば、ファイルを読む形かを区別せず断る */
function checkValue(flag: string, v: string): string | undefined {
  if (v.startsWith('=')) return `${flag} の値が = で始まる（zsh の =cmd 展開）`;
  if (v.includes('://'))
    return `${flag} の値に :// がある（宛先を取り違えさせる）`;
  if (v.includes('@')) return `${flag} の値に @ がある（ファイルを読む形）`;
  if ((flag === '-F' || flag === '--form') && v.includes('<'))
    return `${flag} の値に < がある（ファイルを読む形）`;
  if ((flag === '-H' || flag === '--header') && HOST_HEADER.test(v))
    return `${flag} が Host ヘッダーを指定している（宛先を取り違えさせる）`;
  if ((flag === '-X' || flag === '--request') && !METHOD.test(v))
    return `${flag} の値が HTTP メソッドの形でない`;
  return undefined;
}

/**
 * curl の旗。-L/--location（リダイレクトで本文とヘッダーを別のホストに送り直す）と --retry は無い。
 * 短い旗は `-sS` のようにまとめて書ける
 */
const BARE_LONG = [
  'silent',
  'show-error',
  'fail',
  'include',
  'head',
  'verbose',
];
const BARE_SHORT = 'sSfiIv';
const VALUE_LONG = [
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
];
const VALUE_SHORT = 'XHdFAm';

/** curl の引数。旗は表にあるものだけ、位置引数は URL 1 つだけ。受け入れた URL を返す */
function checkArgs(args: Token[]): { url: string } | { reason: string } {
  const urls: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!.text;
    if (w.startsWith('--')) {
      // `--name=value` の形は使わない（値は次の語）
      const name = w.slice(2);
      if (BARE_LONG.includes(name)) continue;
      if (!VALUE_LONG.includes(name))
        return { reason: `旗 ${w} は許可の一覧にない` };
      const v = args[++i]?.text;
      if (v === undefined) return { reason: `旗 --${name} に値が無い` };
      const bad = checkValue(`--${name}`, v);
      if (bad) return { reason: bad };
    } else if (w.startsWith('-')) {
      const flags = w.slice(1);
      if (flags && [...flags].every((f) => BARE_SHORT.includes(f))) continue;
      if (flags.length === 1 && VALUE_SHORT.includes(flags)) {
        const v = args[++i]?.text;
        if (v === undefined) return { reason: `旗 ${w} に値が無い` };
        const bad = checkValue(w, v);
        if (bad) return { reason: bad };
      } else return { reason: `旗 ${w} は許可の一覧にない` };
    } else if (URL_ARG.test(w)) urls.push(w);
    else return { reason: `位置引数 ${w} が http(s) の URL でない` };
  }
  return urls.length === 1
    ? { url: urls[0]! }
    : { reason: 'URL が 1 つでない' };
}

/** コマンド 1 つが、単純で固定した形か（上の文法に完全に合うときだけ ok。url は、位置引数として受け入れた 1 つ） */
export function parseSelfContained(command: string): SelfContainedResult {
  const tokens = tokenize(command);
  if (typeof tokens === 'string') return no(tokens);
  const [head, ...args] = tokens;
  if (!head) return no('コマンドが空');
  if (head.quoted || head.text !== SELF_CONTAINED_PROGRAM)
    return no(
      `実行ファイルが ${SELF_CONTAINED_PROGRAM} そのものでない（PATH で決まる名前は、ワークスペースの設定で別のものになりうる）`,
    );
  const r = checkArgs(args);
  return 'reason' in r
    ? no(r.reason)
    : { ok: true, program: SELF_CONTAINED_PROGRAM, url: r.url };
}

/** Bash の入力のうち、許可の対象にできるキー。ほかのキー（dangerouslyDisableSandbox など）が付いたものは許可しない */
const BASH_INPUT_KEYS = new Set(['command', 'description', 'timeout']);

/**
 * 許可の対象にできる呼び出しか。道具が Bash で、入力が固定した単純なコマンド 1 つ、入力のどの文字列も印字できる ASCII と改行だけ。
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
