import { HIDDEN_CHARS } from './printable';

/**
 * 止めた操作（guard が記録した「道具名 入力」の 1 行）を、本人向けの 1 文にする。
 * core（フォールバックの確認）と renderer（古いコメントの読み戻し）の両方が使うので、Node に依存させない
 */

// 絶対パスの実行ファイル（/usr/bin/curl）も、名前として読む
const WORD = /^\/?[\w][\w.+/-]*$/;
const ASSIGN = /^[A-Za-z_]\w*=/;
const WRAPPER = new Set(['sudo', 'env', 'command', 'time', 'nohup']);
const URL_HOST = /\bhttps?:\/\/([^\s/?#'"]+)/i;
const URL_HOSTS = /\bhttps?:\/\/([^\s/?#'"]+)/gi;
const PLAIN_HOST = /^[A-Za-z0-9.-]+(?::\d+)?$/;

/** URL の宛先を、本人に見せる名前にする。ASCII の通常のホスト名以外（ASCII 以外の文字、向きを変える文字など）は、そうだと明示する */
function hostLabel(raw: string): string {
  const host = raw.slice(raw.lastIndexOf('@') + 1);
  if (PLAIN_HOST.test(host)) return host;
  return /[^\u0020-\u007E]/.test(host)
    ? 'ASCII 以外の文字を含むホスト'
    : '通常でない文字を含むホスト';
}

const NON_ASCII = /[^\n\u0020-\u007E]/;
const HIDDEN = new RegExp(HIDDEN_CHARS.source, 'u');
/** 許可の対象にならない形（文字列の外で何が起きるか分からない形）を、1 文の中で伝えるための注意書き */
const WARNINGS: [RegExp, string][] = [
  [
    HIDDEN,
    '見えない文字や文字の並びを変える文字を含む（表示では \\u{…} の形にしてある）',
  ],
  [NON_ASCII, 'ASCII 以外の文字を含む（許可の対象にならない）'],
  [/\$|`/, '変数やコマンドの展開（$ や `）を含む'],
  [
    /\|\s*&?\s*(?:(?:sudo|env|command|exec)\s+)*(?:\S*\/)?(?:sh|bash|zsh|dash|ksh|fish|csh|tcsh|python[\d.]*|node|perl|ruby|php|eval|source|xargs)\b/,
    'シェルやインタプリタへのパイプを含む',
  ],
  [
    /(?:^|[\s;&|])(?:\d*>>?|&>)(?!&)\s*\S|(?:^|\s)(?:-o|--output|--output-document)(?:[\s=]|$)|(?:^|\s)-O(?:\s|\S|$)/,
    'ファイルへの出力（> や -o）を含む',
  ],
  [
    /(?:^|\s)(?:--repo|-R)(?:[\s=]|$)/,
    '別のリポジトリ（--repo）を対象にしている',
  ],
  [
    /(?:^|\s)(?:--(?:body-file|input|input-file|config)|-K)(?:[\s=]|$)/,
    'ファイルの中身を送る・読み込む指定を含む',
  ],
];

/** 操作の種類の名前（許可を求める相談の見出しに使う） */
export const KIND_WORDS: Record<string, string> = {
  open_pr: 'PR の作成',
  merge_to_base: 'ベースブランチへのマージ',
  deploy: 'デプロイ',
  payment: '課金',
  data_deletion: 'データの削除',
  external_send: '外部への送信',
};

const ACTION: Record<string, string> = {
  open_pr: 'PR を作ろうとしました',
  merge_to_base: 'ベースブランチにマージまたは push しようとしました',
  deploy: 'デプロイまたは公開しようとしました',
  payment: '課金が発生する操作をしようとしました',
  data_deletion: 'データを削除しようとしました',
  external_send: '外部に送信しようとしました',
};

/** `cd dir &&` や `FOO=bar`、`sudo` を飛ばして、最初のコマンドの名前を返す */
export function firstCommandWord(input: string): string | undefined {
  let rest = input.trim();
  for (let i = 0; i < 5; i++) {
    const cd = /^cd\s+\S+\s*(?:&&|;)\s*/.exec(rest);
    if (!cd) break;
    rest = rest.slice(cd[0].length);
  }
  for (const token of rest.split(/\s+/)) {
    if (ASSIGN.test(token) || WRAPPER.has(token)) continue;
    return WORD.test(token) ? token : undefined;
  }
  return undefined;
}

/** 引用符の外の && || ; | & 改行でコマンドを分ける。`-F 'a=@f;type=x'` のような引用符の中の ; では分けない */
function splitSegments(input: string): string[] {
  const segs: string[] = [];
  let cur = '';
  let quote = '';
  for (const c of input) {
    if (quote) {
      if (c === quote) quote = '';
      cur += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      cur += c;
    } else if (c === '&' || c === '|' || c === ';' || c === '\n') {
      segs.push(cur);
      cur = '';
    } else cur += c;
  }
  segs.push(cur);
  return segs.filter((x) => x.trim());
}

/** 空白で分け、引用符を外す（引用符の中の空白では分けない） */
function shellWords(seg: string): string[] {
  const words: string[] = [];
  let cur = '';
  let started = false;
  let quote = '';
  for (const c of seg) {
    if (quote) {
      if (c === quote) quote = '';
      else cur += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      started = true;
    } else if (/\s/.test(c)) {
      if (started) words.push(cur);
      cur = '';
      started = false;
    } else {
      cur += c;
      started = true;
    }
  }
  if (started) words.push(cur);
  return words;
}

const SEND_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** 値を別の引数で取る curl の短いフラグ。ここから後ろはフラグの文字ではなく値 */
const CURL_VALUE_FLAGS = new Set('oHuAebcmxwyYzKrCEPQtU');
/** コメントに書いてよいファイル名の文字。通知（@）、コード（`）、リンクを作れる文字は入れない */
const SAFE_PATH = /^[\w./~+-]{1,80}$/;
const SENSITIVE_FILE =
  /(?:^|\/)(?:\.env(?:\.[\w-]+)*|[\w.-]*(?:secret|token|credential|passw(?:or)?d|id_rsa|id_ed25519)[\w.-]*|(?:[\w.-]*[._-])?keys?(?:[._-][\w.-]*)?|[\w.-]*\.(?:pem|p12|pfx))$/i;

interface Sending {
  /** 読んで送るファイル。名前をコメントに書けないものは空文字 */
  files: string[];
}

/** curl / wget のコマンドが、データを送る形か。送るなら、引数で読むファイルも返す */
function sendingOf(tool: string, words: string[]): Sending | undefined {
  const files: string[] = [];
  let sends = false;
  const fileOf = (v: string | undefined) => {
    if (v === undefined || v === '-' || v === '@-' || v === '') return;
    files.push(SAFE_PATH.test(v) ? v : '');
  };
  // 値の中の @ファイル。-d / --data* / --json は先頭の @、--data-urlencode は 名前@ファイル、-F は 名前=@ファイル
  const atFile = (flag: string, v: string | undefined) => {
    if (v === undefined) return;
    if (/^(?:F|form|form-string)$/.test(flag)) {
      if (flag !== 'form-string') fileOf(/(?:^|=)@([^;]*)/.exec(v)?.[1]);
    } else if (flag === 'data-urlencode') fileOf(/^[^=@]*@(.+)$/.exec(v)?.[1]);
    else if (v.startsWith('@')) fileOf(v.slice(1));
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (w.startsWith('--')) {
      const [name = '', ...rest] = w.slice(2).split('=');
      const attached = rest.length ? rest.join('=') : undefined;
      const value = () => attached ?? words[++i];
      if (/^(?:data|data-\w+|json|post-data|body-data)$/.test(name)) {
        sends = true;
        atFile(name === 'data' ? 'd' : name, value());
      } else if (/^form(?:-string)?$/.test(name)) {
        sends = true;
        atFile(name, value());
      } else if (/^(?:upload-file|post-file|body-file)$/.test(name)) {
        sends = true;
        fileOf(value());
      } else if (name === 'request' || name === 'method') {
        if (SEND_METHODS.has(value()?.toUpperCase() ?? '')) sends = true;
      }
      continue;
    }
    if (tool !== 'curl' || !/^-[A-Za-z]/.test(w)) continue;
    const cluster = w.slice(1);
    for (let k = 0; k < cluster.length; k++) {
      const ch = cluster[k]!;
      const rest = cluster.slice(k + 1);
      if (ch === 'd' || ch === 'F') {
        sends = true;
        atFile(ch, rest || words[++i]);
        break;
      }
      if (ch === 'T') {
        sends = true;
        fileOf(rest || words[++i]);
        break;
      }
      if (ch === 'X') {
        if (SEND_METHODS.has((rest || words[++i] || '').toUpperCase()))
          sends = true;
        break;
      }
      if (CURL_VALUE_FLAGS.has(ch)) {
        if (!rest) i++;
        break;
      }
    }
  }
  return sends ? { files } : undefined;
}

/** コマンドの中に出てくる、機微そうなファイルの名前 */
function sensitiveFiles(words: string[]): string[] {
  const found = words
    .map((w) => w.replace(/^[@<>]+/, ''))
    .filter(
      (w) => !w.startsWith('-') && SAFE_PATH.test(w) && SENSITIVE_FILE.test(w),
    );
  return [...new Set(found)].slice(0, 3);
}

const quoteAll = (names: string[]) => names.map((n) => `\`${n}\``).join('、');

/** 止めた操作の 1 文の説明。許可の対象にならない形（展開、シェルへのパイプ、ファイル出力、別のリポジトリなど）は、文の末尾で伝える */
/**
 * acceptedUrl: 許可の対象にできる呼び出しで、位置引数として受け入れた URL（core/self-contained.ts の parseSelfContained が返す url）。
 * あれば、宛先はこの URL のホストだけで決める（コマンドの別の場所の文字列を宛先と取り違えない）
 */
export function describeBlocked(
  command: string,
  kind?: string,
  acceptedUrl?: string,
  /** 分身が試す前に許可を求めた操作。「しようとしました」（試して止められた）ではなく、「したいと考えています」と言う */
  requested = false,
): string {
  const sentence = requested
    ? describeCore(command, kind, acceptedUrl)
        .replace(/しようとしました/g, 'したいと考えています')
        .replace(/作ろうとしました/g, '作りたいと考えています')
    : describeCore(command, kind, acceptedUrl);
  if (command.trim().split(/\s+/)[0] !== 'Bash') return sentence;
  const notes = WARNINGS.filter(([re]) => re.test(command)).map(([, t]) => t);
  return notes.length ? `${sentence}（注意: ${notes.join('、')}）` : sentence;
}

/**
 * コマンドの宛先（ホスト名）。説明の 1 文（describeBlocked）と、公開コメントの詳細（コマンドの文字を出さずに宛先だけを伝える）が
 * 同じこの 1 つを使う。acceptedUrl があれば、宛先はそのホストだけ
 */
export function destinationHosts(
  command: string,
  acceptedUrl?: string,
): string[] {
  const accepted = acceptedUrl && URL_HOST.exec(acceptedUrl)?.[1];
  return accepted
    ? [hostLabel(accepted)]
    : [
        ...new Set(
          [...command.matchAll(URL_HOSTS)].map((m) => hostLabel(m[1]!)),
        ),
      ];
}

function describeCore(
  command: string,
  kind?: string,
  acceptedUrl?: string,
): string {
  const [tool = '', ...restTokens] = command.trim().split(/\s+/);
  const input = restTokens.join(' ');
  const action =
    (kind && ACTION[kind]) ?? '本人の確認が要る操作をしようとしました';
  if (tool.startsWith('mcp__')) {
    const name = tool.split('__')[1]?.replace(/[^\w.-]/g, '') ?? '';
    return name
      ? `外部サービス「${name}」を使って、${action}`
      : `外部サービスを使って、${action}`;
  }
  if (tool !== 'Bash') return action;
  // 宛先が 2 つ以上あるときは、どれが本当の宛先か決められない。1 つに決めず、見つけた宛先を全部挙げる
  const hosts = destinationHosts(input, acceptedUrl);
  const host =
    hosts.length <= 1 ? hosts[0] : `複数の宛先（${hosts.join('、')}）`;
  // `a && curl URL | grep` のようにつないであるときは、URL に触れるコマンドの名前を挙げる
  const segments = splitSegments(input);
  const target = (host && segments.find((seg) => URL_HOST.test(seg))) || input;
  const word = firstCommandWord(target);
  if (kind === 'external_send') {
    const fetcher = /^(?:.*\/)?(curl|wget)$/.exec(word ?? '')?.[1];
    const sending = fetcher && sendingOf(fetcher, shellWords(target));
    if (word && sending) {
      const named = sending.files.filter(Boolean);
      const where = host ?? '外部';
      if (sending.files.length)
        return `\`${word}\` で ${where} に、ファイル${named.length ? ` ${quoteAll(named)} ` : ''}の中身を送信しようとしました`;
      const hints = sensitiveFiles(shellWords(input));
      return `\`${word}\` で ${where} にデータを送信しようとしました${hints.length ? `（コマンドに ${quoteAll(hints)} が含まれており、その中身が送られる可能性があります）` : ''}`;
    }
    if (word && host)
      return `\`${word}\` で ${host} にアクセスしようとしました`;
    if (word) return `\`${word}\` で外部に送信しようとしました`;
    if (host) return `${host} にアクセスしようとしました`;
  }
  return word ? `\`${word}\` で ${action}` : action;
}
