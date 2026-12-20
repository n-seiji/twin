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
const envSecrets = (): string[] =>
  ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']
    .map((k) => process.env[k])
    .filter((v): v is string => typeof v === 'string' && v.length >= 8);

export function redact(text: string, extra: string[] = []): string {
  let out = text.replace(AUTH_HEADER, `Authorization: ${MASK}`);
  out = out.replace(BEARER, `Bearer ${MASK}`);
  out = out.replace(CLASSIC_TOKEN, `$1${MASK}`);
  for (const p of PATTERNS) out = out.replace(p, MASK);
  for (const s of [...envSecrets(), ...extra])
    if (s.length >= 8) out = out.split(s).join(MASK);
  return out;
}
