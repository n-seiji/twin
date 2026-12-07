/**
 * 止めた操作（guard が記録した「道具名 入力」の 1 行）を、本人向けの 1 文にする。
 * core（フォールバックの確認）と renderer（古いコメントの読み戻し）の両方が使うので、Node に依存させない
 */

const WORD = /^[\w][\w.+/-]*$/;
const ASSIGN = /^[A-Za-z_]\w*=/;
const WRAPPER = new Set(['sudo', 'env', 'command', 'time', 'nohup']);
const URL_HOST = /\bhttps?:\/\/([\w.-]+)/i;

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

export function describeBlocked(command: string, kind?: string): string {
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
  const host = URL_HOST.exec(input)?.[1];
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
