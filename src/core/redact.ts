/**
 * ログと画面に出す文から、秘密の値を伏せる。エージェントは .env や gh の出力を読むので、
 * ツールの引数や発言に秘密が混ざりうる。完全な検出ではなく、形がはっきりした代表的なものだけを対象にする
 */

const MASK = '[秘匿]';

const PATTERNS: RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{8,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
];
// ヘッダーは値の全体（スキームと資格情報）を伏せる
const AUTH_HEADER = /\bAuthorization:\s*[^\n"']+/gi;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g;
// 古い形式の GitHub のトークンは 40 桁の 16 進で、コミットの sha と同じ形。印のある書き方のときだけ伏せる（sha は残す）
const CLASSIC_TOKEN =
  /(\b(?:token|Bearer)\s+|\b(?:GH_TOKEN|GITHUB_TOKEN)=["']?)[0-9a-f]{40}\b/gi;

/** ANTHROPIC_API_KEY など、今のプロセスに設定されている秘密の値 */
export const envSecrets = (): string[] =>
  ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']
    .map((k) => process.env[k])
    .filter((v): v is string => typeof v === 'string' && v.length >= 8);

// 次の見出しを越えて END を探すと、途中で切れた鍵が続く入力で同じ範囲を何度も走査する。
const PRIVATE_KEY =
  /-----BEGIN ((?:[A-Z0-9]+ )*PRIVATE KEY)-----([\s\S]*?)(?=-----BEGIN |$)/g;

function maskPrivateKey(original: string, kind: string, rest: string): string {
  const marker = '-----END ' + kind + '-----';
  const close = rest.indexOf(marker);
  if (close >= 0) {
    return /[A-Za-z0-9+/=]{16}/.test(rest.slice(0, close))
      ? MASK + rest.slice(close + marker.length)
      : original;
  }
  // 文字列化した改行、引用や diff の印、行番号を飛ばす。見出しに言及しただけの文は残す。
  const token =
    /([A-Za-z0-9+/=]{16,}|(?:Proc-Type|DEK-Info):[^\r\n\\]*)|[\s"'>+\x60-]|\\+[nr]|\d{1,8}[:\t| ]/y;
  let end = 0;
  for (let part = token.exec(rest); part; part = token.exec(rest)) {
    if (part[1]) end = token.lastIndex;
  }
  return end ? MASK + rest.slice(end) : original;
}

export function redact(text: string, extra: string[] = []): string {
  let out = text.replace(PRIVATE_KEY, maskPrivateKey);
  out = out.replace(AUTH_HEADER, `Authorization: ${MASK}`);
  out = out.replace(BEARER, `Bearer ${MASK}`);
  out = out.replace(CLASSIC_TOKEN, `$1${MASK}`);
  for (const p of PATTERNS) out = out.replace(p, MASK);
  for (const s of [...envSecrets(), ...extra])
    if (s.length >= 8) out = out.split(s).join(MASK);
  return out;
}
