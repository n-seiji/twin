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
  const word = firstCommandWord(
    (host && input.split(/&&|\|\||;|\|/).find((seg) => URL_HOST.test(seg))) ||
      input,
  );
  if (kind === 'external_send') {
    if (word && host)
      return `\`${word}\` で ${host} にアクセスしようとしました`;
    if (word) return `\`${word}\` で外部に送信しようとしました`;
    if (host) return `${host} にアクセスしようとしました`;
  }
  return word ? `\`${word}\` で ${action}` : action;
}
