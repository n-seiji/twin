/**
 * 公開コメントに書く、操作の「照合用の控え」。コマンドの文字は 1 文字も含めない（公開リポジトリのコメントは、本人が答える前から誰にでも
 * 読める。コマンドには、データや URL の秘密が書かれうる）。道具の名前、宛先、入力の長さ、入力の SHA-256 だけを書く。
 * 本人はアプリに出る全文の長さと SHA-256 を見比べて、同じ操作だと確かめられる。全文は、core の記録を持つこの Mac のアプリだけが出す。
 * core（書く側）と renderer（読み戻す側）が同じ形を使う。Node にも DOM にも依存しない
 */

/** 入力の長さは、正規化した入力（キーを並べ替えた JSON）の文字数。SHA-256 もこの文字列のもの */
export interface OperationSummary {
  n: number;
  tool: string;
  hosts: string[];
  /** 入力を記録できなかった操作では undefined */
  length?: number;
  sha256?: string;
}

/** 宛先が見つからないときの書き方 */
const NO_HOST = 'なし';
const NO_INPUT = '入力は記録できませんでした';

export function operationLine(o: OperationSummary): string {
  const input =
    o.length !== undefined && o.sha256
      ? `入力 ${o.length} 文字 / SHA-256 ${o.sha256}`
      : NO_INPUT;
  return `操作 ${o.n}: ${o.tool} / 宛先: ${o.hosts.join('、') || NO_HOST} / ${input}`;
}

const LINE =
  /^操作 (\d+): (\S+) \/ 宛先: (.*?) \/ (?:入力 (\d+) 文字 \/ SHA-256 ([0-9a-f]{64})|入力は記録できませんでした)$/;

/** 照合用の控えを読み戻す。全部の行がこの形のときだけ返す（古いコメントの、コマンドの全文が入った詳細は undefined） */
export function parseOperationLines(
  body: string,
): OperationSummary[] | undefined {
  const lines = body
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return undefined;
  const out: OperationSummary[] = [];
  for (const line of lines) {
    const m = LINE.exec(line);
    if (!m) return undefined;
    out.push({
      n: Number(m[1]),
      tool: m[2]!,
      hosts: m[3] === NO_HOST ? [] : m[3]!.split('、'),
      ...(m[4] && m[5] ? { length: Number(m[4]), sha256: m[5] } : {}),
    });
  }
  return out;
}

/** 本人に見せる、アプリが持つ操作の全文の 1 件（core の記録から作る。コメントの文面からは作らない） */
export interface RecordedOperation {
  n: number;
  tool: string;
  /** 入力の全文（切らない） */
  display: string;
  length: number;
  sha256: string;
}
