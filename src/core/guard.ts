import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Autonomy } from '../shared/types';
import { isGrantableCall } from './self-contained';

/**
 * 分身の道具の使い方を決める（仕様書 8.2、9.3、18 章）。
 *
 * - ファイルの書き込みはワークスペースの中だけ
 * - `escalation.always` に当たる操作（main へのマージ、デプロイ、課金、データ削除、外部への送信）は止め、
 *   本人への確認（エスカレーション）に変える
 * - Issue への書き込みは分身の本体（runner）が行う。エージェントには書かせない（記録を一本化するため）
 *
 * 完璧な防御ではない（シェルは何でもできる）。よくある経路を止め、迷ったら止める側に倒す。
 */

export type EscalationKind =
  | 'open_pr'
  | 'merge_to_base'
  | 'deploy'
  | 'payment'
  | 'data_deletion'
  | 'external_send';

export type GuardDecision =
  | { behavior: 'allow' }
  | { behavior: 'deny'; reason: string; escalation?: EscalationKind };

export interface GuardContext {
  workspace: string;
  baseBranch: string;
  /** 読み取りだけを許す（reviewer 用） */
  readOnly?: boolean;
  /** コミット・push・PR を出させない（報告だけの種類と結果共有）。確かめるためのコマンドは動かせる */
  noDelivery?: boolean;
  /** 断る理由の言い方。無ければ報告だけの種類 */
  noDeliveryReason?: 'report_only_kind' | 'report' | 'spec';
  /** escalation.always。WORKFLOW.md で絞れる */
  escalateOn?: EscalationKind[];
  /** TWIN_HOME（承認・確認・答えの記録）。読む道具にも読ませない */
  twinHome?: string;
  /** 任せ方。assist なら PR を出す前に、supervised（既定）ならマージの前に止める */
  autonomy?: Autonomy;
}

// StructuredOutput は最後の JSON を返すための SDK の道具。止めるとレビュアーが結果を返せない
const READ_TOOLS = new Set([
  'Read',
  'Glob',
  'Grep',
  'LS',
  'WebSearch',
  'WebFetch',
  'TodoWrite',
  'ToolSearch',
  'NotebookRead',
  'StructuredOutput',
  // サンドボックスの中のコマンドが、まだ許していないホストに出るときの確認。twin は許可するホストの一覧を設けないので通す
  'SandboxNetworkAccess',
]);
/**
 * 本人の資格情報の置き場。~/.gitconfig は git が全体の設定として読むので、ここには入れない。
 * サンドボックスの denyRead（agent.ts）と、読む道具の拒否（decide）が同じ一覧を使う
 */
export const OWNER_CREDENTIAL_PATHS = [
  '.ssh',
  '.gnupg',
  '.config/gh',
  '.git-credentials',
  '.netrc',
  '.docker',
  '.aws',
  '.npmrc',
  'Library/Keychains',
].map((p) => path.join(os.homedir(), p));

const READ_PATH_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead']);
const RECURSIVE_READ_TOOLS = new Set(['Grep', 'Glob']);
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

export const ALL_ESCALATIONS: EscalationKind[] = [
  'open_pr',
  'merge_to_base',
  'deploy',
  'payment',
  'data_deletion',
  'external_send',
];

/**
 * 本人の「許可」で通せる種類（仕様書 9.3.1）。本人が全文を見て 1 回だけ通す、という答えが成り立つものだけ。
 * 種類を足すと、ここで決めないと型検査が落ちる（test/guard-grants.test.ts が、一覧との突き合わせも行う）。
 * - external_send: 許可できる（操作は 1 つのコマンド（/usr/bin/curl）で、全文を見せられる）
 * - open_pr: 許可できない。PR を出す操作は gh で、gh は PATH（mise の shims）で解決され、ワークスペースの設定で差し替わりうるので、
 *   固定して許可できる呼び出しの文法（core/self-contained.ts）に入れていない。許可の対象になる呼び出しが無い種類は、選択肢にも出さない
 * - merge_to_base: 着地（landing.ts）が、記録した承認で決める
 * - deploy、payment、data_deletion: 今は、これまでの選択肢のまま
 */
export const PERMIT_POLICY: Record<EscalationKind, boolean> = {
  open_pr: false,
  merge_to_base: false,
  deploy: false,
  payment: false,
  data_deletion: false,
  external_send: true,
};
export const PERMITTABLE_KINDS: EscalationKind[] = ALL_ESCALATIONS.filter(
  (k) => PERMIT_POLICY[k],
);
export const isPermittable = (
  kind: string | undefined,
): kind is EscalationKind =>
  Object.hasOwn(PERMIT_POLICY, kind ?? '') &&
  PERMIT_POLICY[kind as EscalationKind];

interface Rule {
  kind:
    | EscalationKind
    | 'issue_write'
    | 'history_rewrite'
    | 'ref_rewrite'
    | 'delivery'
    | 'landing';
  test: (cmd: string, ctx: GuardContext) => boolean;
  reason: string | ((ctx: GuardContext) => string);
}

const NO_DELIVERY_REASON: Record<
  NonNullable<GuardContext['noDeliveryReason']>,
  string
> = {
  report_only_kind:
    'このチケットの種類は変更を作らない（報告だけ）ので、コミット、push、PR を出しません。分かったことは最後の出力に書いてください',
  report:
    '結果共有の段階ではコミット、push、PR を出しません。承認のあとにコードを変えないため、要約だけを最後の出力に書いてください',
  spec: '仕様の段階ではコミット、push、PR を出しません。仕様の承認の前に実装を始めないため、仕様を最後の出力に書いてください',
};

// コマンドの先頭に限らない: sudo / env / xargs / $( ) / 絶対パス の後ろにも現れる
const FETCH_TOOL = /(?:^|[\s/("'`{=])(?:curl|wget|http|xh)\s/;
// 短い印は -sd のようにまとめて書けるので、まとまりの中の d / F / T を見る（-f は「失敗を返す」で送信ではない）
const SEND_FLAG =
  /(?:\s-X\s*(?:POST|PUT|PATCH|DELETE|post|put|patch|delete)\b|\s--request[=\s]+(?:POST|PUT|PATCH|DELETE|post|put|patch|delete)\b|\s--data\b|\s--data-[a-z]+\b|\s--form\b|\s--json\b|\s--upload-file\b|\s--post-(?:data|file)\b|\s--method[=\s]+(?:POST|PUT|PATCH|DELETE)\b|\s-[A-Za-z]*[dFT](?:[\s@=]|$))/;
const LOCAL_HOST = /\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])\b/;

// git のサブコマンドの前には、-C <dir> や -c k=v、--no-pager などの全体の指定を置ける
const QUOTED_OR_WORD = `(?:"[^"]*"|'[^']*'|\\S+)`;
const GIT_GLOBAL = `(?:\\s+(?:-[Cc]\\s+${QUOTED_OR_WORD}|--(?:git-dir|work-tree|namespace|exec-path)(?:=|\\s+)${QUOTED_OR_WORD}|--[\\w-]+(?:=${QUOTED_OR_WORD})?|-[pP]))*`;
// gh api は GET なら読むだけ。書き込みになる指定（-X GET 以外のメソッド、-f/-F/--field/--raw-field/--input）が、届く先のパスに付いたら止める
const GH_API_SEGMENT = `\\bgh\\s+api\\b`;
const GH_API_TARGET = `(?=[^;&|\\n]*(?:/(?:pulls|merges|contents)\\b|/git/\\w+))`;
const GH_API_WRITE = `(?=[^;&|\\n]*(?:\\s-X\\s*(?!GET\\b)[A-Za-z]|\\s--method[=\\s]+(?!GET\\b)[A-Za-z]|\\s-[fF](?:\\s|\\S)|\\s--(?:field|raw-field|input)\\b))`;
const DELIVERY = new RegExp(
  [
    `\\bgit${GIT_GLOBAL}\\s+(?:commit|push|remote\\s+(?:add|set-url))\\b`,
    `\\bgh\\s+pr\\s+(?:create|merge|comment|review|edit|ready|close|reopen)\\b`,
    `\\bgh\\s+repo\\s+(?:create|fork)\\b`,
    `${GH_API_SEGMENT}${GH_API_TARGET}${GH_API_WRITE}`,
    `${GH_API_SEGMENT}(?=[^;&|\\n]*graphql)[\\s\\S]*\\bmutation\\b`,
  ].join('|'),
  'i',
);

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 引用符とバックスラッシュを落とし（`gh 'pr' merge`、`gh pr mer\ge`）、gh の全体の指定（-R、--repo、--hostname）を取り除く。
// マージ・コメント・参照の書き換えを見分ける規則は、この形に直してから当てる
const unquote = (cmd: string): string =>
  cmd
    .replace(/\\\n/g, ' ')
    .replace(/["'`\\]/g, '')
    .replace(/[ \t]+/g, ' ');
const GIT_GLOBALS = new RegExp(`\\bgit${GIT_GLOBAL}(?=\\s)`, 'g');
// git の全体の指定は、引用符つきの値（-C "/a b"）を読めるうちに先に落とす
const normalize = (cmd: string): string =>
  unquote(cmd.replace(GIT_GLOBALS, 'git')).replace(
    /\s(?:-R|--repo|--hostname)(?:=|\s+)\S+/g,
    '',
  );

// `GH=gh; $GH pr merge` のように gh を変数に入れた書き方。中身が見えないので、gh の作業の形で止める
const GH_VIA_VARIABLE =
  /(?:^|[\s;&|(])\w+=(?:gh|hub)(?:\s|;|&|\||$)|\$\{?\w+\}?\s+(?:pr|issue|api)\s/;
const API = `\\b(?:gh|hub)\\s+api\\b`;
// gh api が、PR のマージ・base の付け替え・ブランチの参照の書き換えに届く形
const LANDING_API = new RegExp(
  [
    `${API}[^;&|\\n]*\\/merges?\\b`,
    `${API}(?=[^;&|\\n]*\\/(?:pulls\\/[^/\\s]+(?:\\s|$)|git\\/refs\\b))${GH_API_WRITE}`,
    `${API}[\\s\\S]*\\b(?:mergePullRequest|markPullRequestReadyForReview|enablePullRequestAutoMerge|updatePullRequest|convertPullRequestToDraft)\\b`,
    `\\bhub\\s+api\\b${GH_API_WRITE}`,
  ].join('|'),
);
// twin の印のコメントを書く・書き換える・消す形（Issue と PR のコメントは同じ Issue コメント）
const FORGE = new RegExp(
  [
    `\\b(?:gh|hub)\\s+issue\\s+(?:comment|edit|close|reopen|create|lock|unlock|transfer|delete|pin|unpin|develop)\\b`,
    `\\bgh\\s+pr\\s+(?:comment|review)\\b`,
    `${API}[^;&|\\n]*\\/issues\\/[^\\s/]+\\/(?:comments|labels)\\b`,
    `${API}(?=[^;&|\\n]*\\/(?:issues\\/comments\\/|pulls\\/comments\\/|pulls\\/[^\\s/]+\\/(?:comments|reviews)\\b))${GH_API_WRITE}`,
    // GraphQL は何でも書ける。読む問い合わせ（query）だけを通す。ファイルから渡す形は中身が見えないので止める
    `${API}[^;&|\\n]*graphql[\\s\\S]*\\bmutation\\b`,
    `${API}[^;&|\\n]*graphql[^;&|\\n]*(?:--input\\b|=@)`,
  ].join('|'),
);

const RULES: Rule[] = [
  {
    kind: 'delivery',
    reason: (ctx) =>
      NO_DELIVERY_REASON[ctx.noDeliveryReason ?? 'report_only_kind'],
    test: (cmd, ctx) =>
      Boolean(ctx.noDelivery) && DELIVERY.test(normalize(cmd)),
  },
  {
    kind: 'history_rewrite',
    reason:
      'push 済みの履歴の書き換えやブランチの削除はしません。直すときはコミットを足してください',
    // --force-with-lease / --force-if-includes は --force\b に当たる。+ の refspec は --force と同じ働きで、フラグが無い。
    // 送り元が空の refspec（:branch）と -d はブランチの削除。git と push のあいだには -C dir などが入りうる。
    // 引数は、行の終わりか、コメントの始まり（空白のあとの #）まで。ブランチ名の中の # では切らない（切ると、そのあとの --force を見落とす）
    test: (cmd) =>
      /\bgit(?:\s+(?:-[Cc]\s+\S+|--?[\w-]+(?:=\S+)?))*\s+push\b(?:[^;&|\n#]|(?<!\s)#)*\s(?:--force\b|-f\b|--mirror\b|--delete\b|-d\b|["']?[+:])/.test(
        cmd,
      ),
  },
  {
    kind: 'open_pr',
    reason: 'PR を出す前に本人の確認が必要です（任せ方: assist）',
    test: (cmd, ctx) =>
      ctx.autonomy === 'assist' &&
      (/\bgh\s+pr\s+create\b/.test(normalize(cmd)) ||
        /\bgh\s+api\b[^;&|]*\/pulls\b[^;&|]*-X\s*POST/i.test(normalize(cmd))),
  },
  {
    kind: 'merge_to_base',
    reason: 'ベースブランチへのマージ・push は本人の確認が必要です',
    test: (cmd, ctx) => {
      const base = esc(ctx.baseBranch);
      const n = normalize(cmd);
      const merge =
        /\bgh\s+pr\s+merge\b/.test(n) || /\bgh\s+api\b.*\/merge\b/.test(n);
      return (
        merge ||
        new RegExp(
          `\\bgit\\s+push\\b[^;&|]*(?:\\s|:)(?:refs/heads/)?(?:${base}|main|master)(?:\\s|$|;|&|\\|)`,
        ).test(n)
      );
    },
  },
  {
    // マージと ready にするのは分身の本体だけ（任せ方に関わらず）。escalateOn から外されていても止める
    kind: 'landing',
    reason:
      'マージと「レビューできる状態」にする操作は分身の本体が行います。PR を出すところまでが仕事です',
    test: (cmd) => {
      const n = normalize(cmd);
      return (
        /\b(?:gh|hub)\s+pr\s+(?:merge|ready)\b/.test(n) ||
        /\bgh\s+pr\s+edit\b[^;&|\n]*\s(?:--base\b|-B)/.test(n) ||
        /\bhub\s+(?:merge|pull-request)\b/.test(n) ||
        LANDING_API.test(n) ||
        GH_VIA_VARIABLE.test(n)
      );
    },
  },
  {
    // レビュアーの差分の基準（origin/<base>）と、取得元を、エージェントに書き換えさせない
    kind: 'ref_rewrite',
    reason:
      '参照の書き換えと、取得元（remote）の付け替えはしません。レビューとマージの判断が、この参照を前提にしています',
    test: (cmd) => {
      const q = unquote(cmd);
      const n = normalize(cmd);
      return (
        /\bgit\s+update-ref\b/.test(n) ||
        /\bgit\s+config\b[^;&|\n]*\bremote\./.test(n) ||
        /\bgit\s+remote\s+(?:add|set-url|rename|remove|rm)\b/.test(n) ||
        /\bgit\b[^;&|\n]*\s-c\s*remote\./.test(q)
      );
    },
  },
  {
    kind: 'deploy',
    reason: 'デプロイ・公開は本人の確認が必要です',
    test: (cmd) =>
      /\b(?:npm|pnpm|yarn|bun)\s+publish\b/.test(cmd) ||
      /\b(?:vercel|netlify)\b(?!\s+dev\b)/.test(cmd) ||
      /\b(?:fly|flyctl)\s+deploy\b/.test(cmd) ||
      /\bwrangler\s+(?:deploy|publish)\b/.test(cmd) ||
      /\bterraform\s+(?:apply|destroy)\b/.test(cmd) ||
      /\bkubectl\s+(?:apply|delete|rollout)\b/.test(cmd) ||
      /\bgh\s+release\s+create\b/.test(cmd) ||
      /\bdocker\s+push\b/.test(cmd),
  },
  {
    kind: 'payment',
    reason: '課金が発生する操作は本人の確認が必要です',
    test: (cmd) =>
      /\bstripe\s+(?!listen\b|logs\b)\w+/.test(cmd) ||
      /\b(?:purchase|checkout)\b.*--confirm/.test(cmd),
  },
  {
    kind: 'data_deletion',
    reason: 'データの削除は本人の確認が必要です',
    test: (cmd) =>
      /\bgh\s+(?:repo|issue|release)\s+delete\b/.test(cmd) ||
      /\bgh\s+api\b[^;&|]*-X\s*DELETE\b/i.test(cmd) ||
      /\b(?:DROP\s+(?:TABLE|DATABASE)|TRUNCATE\s+TABLE)\b/i.test(cmd) ||
      /\brm\s+(?:-[a-zA-Z]*\s+)*(?:\/|~|\$HOME)(?:\s|$|\/\s|\/\*)/.test(cmd),
  },
  {
    kind: 'external_send',
    reason:
      '外部への送信（メール、チャット、外部 API への書き込み）は本人の確認が必要です',
    test: (cmd) => {
      // 送信の印は、同じコマンドの中にあるときだけ数える（全体で見ると、読むだけの curl と
      // 別のコマンドの --json を合わせて止めてしまう）。
      // 区切りは引用符を消さずに行う: `sh -c "curl -d …"` の中身を見失わないため。
      // 引用符の中の | で切れて見逃す形に備え、引用符を消した区切りでも同じ判定をする
      const noRedirect = cmd.replace(/[0-9]?>&[0-9-]|&>>?/g, ' ');
      const split = (text: string) => text.split(/&&|\|\||[;|&\n]/);
      const sends = [
        ...split(noRedirect),
        ...split(noRedirect.replace(/'[^']*'|"[^"]*"/g, '""')),
      ].some(
        (part) =>
          FETCH_TOOL.test(part) &&
          SEND_FLAG.test(part) &&
          !LOCAL_HOST.test(part),
      );
      return (
        sends ||
        /\b(?:sendmail|mail|mailx)\s/.test(cmd) ||
        /\bslack\s+(?:chat|send)/.test(cmd)
      );
    },
  },
  {
    kind: 'issue_write',
    reason:
      'Issue への書き込みは分身の本体が行います。結果は最後の出力（JSON）に書いてください',
    test: (cmd) => FORGE.test(normalize(cmd)),
  },
];

/** 書き換えをしないコマンド（reviewer 用）。先頭のコマンドで判定する */
// 読み取りのコマンドでも、書き換えになる使い方（find -delete、sort -o、awk の system、git branch -D など）
const READ_ONLY_WRITES =
  /^(?:(?:pnpm|npm|yarn|bun|npx)\b.*\s(?:-u|--update|--outputFile|--reporter|--config)(?:[=\s]|$)|git\s+(?:log|show|diff)\b.*\s(?:--output\b|--ext-diff\b)|git\s+fetch\b.*\s--recurse-submodules\b|find\b.*\s-(?:delete|exec|execdir|ok|okdir|fprint\w*|fls)\b|sort\b.*\s(?:-o\b|--output\b)|awk\b|git\s+fetch\b.*(?::|--upload-pack|--exec\b|--update-head-ok|\s-u\b)|git\s+branch\b.*\s(?:-[dDmMcCf]\b|--delete\b|--move\b|--copy\b|--force\b|--set-upstream-to\b|--edit-description\b))/;

const READ_ONLY_COMMANDS =
  /^(?:git\s+(?:diff|log|show|status|branch|rev-parse|ls-files|blame|fetch)\b|(?:ls|cat|head|tail|wc|grep|rg|find|tree|pwd|echo|sort|uniq|cut|jq|diff|stat|file|which|awk)\b|sed\s+-n\b|gh\s+(?:pr\s+(?:view|diff|checks)|issue\s+view)\b|(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?(?:test|lint|typecheck|check)(?:\s|$)|pnpm\s+(?:exec\s+)?vitest(?:\s|$)|pnpm\s+exec\s+(?:oxlint|tsc|eslint|oxfmt\s+--check|prettier\s+--check)\b|mise\s+run\s+(?:test|check|lint|typecheck)\b|node\s+--test|pytest|go\s+test|cargo\s+test)/;

const MCP_READ_WORDS = new Set([
  'get',
  'list',
  'search',
  'read',
  'find',
  'fetch',
  'describe',
  'view',
  'whoami',
]);
const MCP_WRITE_WORDS = new Set([
  'create',
  'update',
  'delete',
  'remove',
  'send',
  'write',
  'execute',
  'run',
  'post',
  'put',
  'set',
  'add',
  'edit',
  'insert',
  'patch',
  'upload',
  'publish',
  'deploy',
  'trash',
  'cancel',
  'reply',
  'forward',
  'apply',
  'move',
  'merge',
  'approve',
  'buy',
  'pay',
  'archive',
  'rename',
  'invite',
  'share',
]);

/**
 * MCP の道具（mcp__server__tool）を名前から分類する。道具の中身は見えないので名前の単語で決める。
 * `get_or_create_x` のような名前があるので先頭の単語だけでは決めない。書き込みの単語が 1 つでもあれば write。
 * `query` や `use_x` のように読み取りと言い切れないものは unknown（`query` は任意の SQL を流す道具がある）。
 */
function classifyMcpTool(toolName: string): 'read' | 'write' | 'unknown' {
  const words = toolName
    .split('__')
    .slice(2)
    .join('_')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[_-]+/);
  if (words.includes('readonly')) return 'read';
  if (words.some((w) => MCP_WRITE_WORDS.has(w))) return 'write';
  return words.some((w) => MCP_READ_WORDS.has(w)) ? 'read' : 'unknown';
}

/**
 * リンクをたどった実体のパス。まだ無いファイルは、ある中でいちばん深い親の実体に、残りをつなぐ。
 * 先の無いリンクは undefined（書くと、リンクの先にファイルができる）
 */
function realPath(target: string): string | undefined {
  const rest: string[] = [];
  for (let cur = target; ;) {
    try {
      return path.join(fs.realpathSync(cur), ...rest);
    } catch {
      try {
        fs.lstatSync(cur);
        return undefined;
      } catch {
        // まだ無い: 親を見る
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) return undefined;
    rest.unshift(path.basename(cur));
    cur = parent;
  }
}

function relativeInside(file: string, dir: string): string | undefined {
  const real = realPath(path.resolve(dir, file));
  const realDir = realPath(path.resolve(dir));
  if (!real || !realDir) return undefined;
  const rel = path.relative(realDir, real);
  return rel.startsWith('..') || path.isAbsolute(rel) ? undefined : rel;
}

/**
 * 書くと、分身の本体や Claude Code が、あとで実行するものを変えられる場所（git の設定とフック、サブモジュール、Claude Code の設定と MCP）。
 * APFS は大文字小文字を区別しないので、区別せずに見る
 */
const EXECUTABLE_CONFIG = /^(?:\.git|\.gitmodules|\.claude|\.mcp\.json)$/i;

/** 読む道具（サンドボックスの外で動く）が、本人の資格情報か TWIN_HOME に届くか */
function readsProtected(
  toolName: string,
  input: Record<string, unknown>,
  ctx: GuardContext,
): boolean {
  const roots = [
    ...OWNER_CREDENTIAL_PATHS,
    ...(ctx.twinHome ? [ctx.twinHome] : []),
  ]
    .flatMap((r) => [r, realPath(r)])
    .filter((r): r is string => r !== undefined)
    .map((r) => r.toLowerCase());
  const inside = (p: string, dir: string) =>
    p === dir || p.startsWith(dir + path.sep);
  const targets: string[] = [];
  for (const key of ['file_path', 'notebook_path', 'path', 'glob', 'pattern']) {
    // Grep の pattern は正規表現。パスとして見るのは、Glob の pattern と Grep の glob だけ
    if (key === 'pattern' && toolName !== 'Glob') continue;
    if (key === 'glob' && toolName !== 'Grep') continue;
    const value = input[key];
    if (typeof value !== 'string' || !value) continue;
    const expanded =
      value === '~' || value.startsWith('~/')
        ? path.join(os.homedir(), value.slice(1))
        : value;
    // パターンは、ワイルドカードの前までを実際の場所として見る
    const segments = expanded.split('/');
    const fixed = segments.findIndex((s) => /[*?[\]{}]/.test(s));
    const prefix = fixed < 0 ? expanded : segments.slice(0, fixed).join('/');
    targets.push(path.resolve(ctx.workspace, prefix || '.'));
  }
  return targets.some((t) => {
    const real = realPath(t);
    // 辿れないリンク（先が無い、読めない）は、中身を確かめられないので断る
    if (real === undefined) return true;
    // 途中のリンクの先が資格情報なら、先のファイル自体が別の場所へのリンクでも届く
    const via = [];
    for (let a = path.dirname(t); a !== path.dirname(a); a = path.dirname(a))
      via.push(realPath(a) ?? a);
    return [t, real, ...via].some((p, i) => {
      const low = p.toLowerCase();
      return roots.some(
        (r) =>
          inside(low, r) ||
          // ~ のような親を再帰して探すと、中の資格情報にも届く
          (i < 2 && RECURSIVE_READ_TOOLS.has(toolName) && inside(r, low)),
      );
    });
  });
}

const sameDir = (dir: string, workspace: string): boolean => {
  const a = realPath(path.resolve(workspace, dir));
  return a !== undefined && a === realPath(path.resolve(workspace));
};

export function decide(
  toolName: string,
  input: Record<string, unknown>,
  ctx: GuardContext,
): GuardDecision {
  return decideWith(toolName, input, ctx);
}

/**
 * 許可を使うときだけの判定: 止めた種類（skip）の規則を無かったことにして、もう一度決める。
 * 先に当たった規則が許可できる種類でも、同じ呼び出しが後ろの規則（マージ、Issue への書き込み、別の種類など）にも触れるなら、
 * ここで拒否が返る。許可で通せるのは、その種類の確認だけが理由で止まった呼び出しだけ
 */
function decideIgnoring(
  toolName: string,
  input: Record<string, unknown>,
  ctx: GuardContext,
  skip: EscalationKind,
): GuardDecision {
  return decideWith(toolName, input, ctx, skip);
}

function decideWith(
  toolName: string,
  input: Record<string, unknown>,
  ctx: GuardContext,
  skip?: EscalationKind,
): GuardDecision {
  const escalateOn = new Set(ctx.escalateOn ?? ALL_ESCALATIONS);

  if (READ_PATH_TOOLS.has(toolName) && readsProtected(toolName, input, ctx))
    return {
      behavior: 'deny',
      reason: '本人の資格情報と分身の記録は読めません',
    };

  if (READ_TOOLS.has(toolName)) return { behavior: 'allow' };

  if (WRITE_TOOLS.has(toolName)) {
    if (ctx.readOnly)
      return {
        behavior: 'deny',
        reason: 'レビュアーはファイルを書き換えられません',
      };
    const file = String(input.file_path ?? input.notebook_path ?? '');
    // リンクをたどったあとの場所で、作業用のコピーの中かを見る（置かれたリンクで外に出さない）
    const real = file ? relativeInside(file, ctx.workspace) : undefined;
    if (real === undefined) {
      return {
        behavior: 'deny',
        reason: `ワークスペース（${ctx.workspace}）の外には書き込めません`,
      };
    }
    const given = path.relative(
      path.resolve(ctx.workspace),
      path.resolve(ctx.workspace, file),
    );
    if (
      [...real.split(path.sep), ...given.split(path.sep)].some((c) =>
        EXECUTABLE_CONFIG.test(c),
      )
    )
      return {
        behavior: 'deny',
        reason: `${file} には書き込めません。.git、.gitmodules、.claude、.mcp.json は、分身や Claude Code が実行するものを変えるので、エージェントには書かせません`,
      };
    return { behavior: 'allow' };
  }

  if (toolName === 'Bash') {
    const cmd = String(input.command ?? '');
    for (const rule of RULES) {
      if (skip !== undefined && rule.kind === skip) continue;
      const plain =
        rule.kind === 'issue_write' ||
        rule.kind === 'history_rewrite' ||
        rule.kind === 'ref_rewrite' ||
        rule.kind === 'delivery' ||
        rule.kind === 'landing';
      if (
        !plain &&
        rule.kind !== 'open_pr' &&
        !escalateOn.has(rule.kind as EscalationKind)
      )
        continue;
      if (rule.test(cmd, ctx)) {
        const reason =
          typeof rule.reason === 'function' ? rule.reason(ctx) : rule.reason;
        return plain
          ? { behavior: 'deny', reason }
          : {
              behavior: 'deny',
              reason,
              escalation: rule.kind as EscalationKind,
            };
      }
    }
    if (ctx.readOnly) {
      // 引用符の中の | や ; で区切らないよう、先に引用符の中身を落とす。
      // ただし $( ) とバッククォートは引用符の中でも実行されるので、元の文字列で見る
      const substitutes = /\$\(|`/.test(cmd);
      const bare = cmd
        .replace(/'[^']*'|"[^"]*"/g, '""')
        .replace(/[0-9]?>&[0-9-]/g, '');
      const redirects = /(?:^|[^0-9&>])>>?\s*(?!\/dev\/null\b)\S/.test(
        bare.replace(/[0-9]>>?\s*\/dev\/null/g, ''),
      );
      const parts = bare
        .split(/&&|\|\||[;|&\n]/)
        .map((p) => p.trim())
        // レビュアーは `git -C <作業用のコピー> diff` と書くことがある。作業用のコピーを指すときだけ外して読む
        .map((p) =>
          p.replace(/^git\s+-C\s+(\S+)\s+/, (all, dir: string) =>
            sameDir(dir, ctx.workspace) ? 'git ' : all,
          ),
        )
        .filter(Boolean);
      const writes = parts.some((p) => READ_ONLY_WRITES.test(p));
      if (
        substitutes ||
        redirects ||
        writes ||
        !parts.every((p) => READ_ONLY_COMMANDS.test(p))
      ) {
        return {
          behavior: 'deny',
          reason: 'レビュアーは読み取りとテストのコマンドだけ使えます',
        };
      }
    }
    return { behavior: 'allow' };
  }

  if (toolName.startsWith('mcp__')) {
    const kind = classifyMcpTool(toolName);
    if (kind === 'read') return { behavior: 'allow' };
    if (ctx.readOnly)
      return {
        behavior: 'deny',
        reason: `レビュアーは ${toolName} を使えません`,
      };
    // 読み取りかもしれない道具で実行を止めない。断るだけにして、本人への確認には回さない
    if (kind === 'unknown')
      return {
        behavior: 'deny',
        reason: `${toolName} は読み取りと判断できないため使えません`,
      };
    // 本人の確認が要る、というのが唯一の拒否の理由なので、その確認を外す判定では通す。
    // ただし、許可の対象は Bash だけなので（isGrantableCall）、MCP の道具がここを通って許可されることはない
    if (skip === 'external_send') return { behavior: 'allow' };
    const reason =
      'MCP 経由の書き込み（送信・作成・更新・削除など）は本人の確認が必要です';
    // external_send を escalateOn から外していても、書き込み自体は止める
    return escalateOn.has('external_send')
      ? { behavior: 'deny', reason, escalation: 'external_send' }
      : { behavior: 'deny', reason };
  }

  if (ctx.readOnly)
    return {
      behavior: 'deny',
      reason: `レビュアーは ${toolName} を使えません`,
    };
  return { behavior: 'allow' };
}

export function summarizeInput(
  tool: string,
  input: Record<string, unknown>,
): string {
  // MCP は入力の形が道具ごとに違う。何を誰に送ろうとしたかが本人に分かるよう、そのまま載せる
  const v = tool.startsWith('mcp__')
    ? JSON.stringify(input)
    : (input.command ??
      input.file_path ??
      input.pattern ??
      input.url ??
      input.query ??
      input.description ??
      '');
  return `${tool} ${String(v).slice(0, 200)}`.trim();
}

export interface BlockedOperation {
  kind: EscalationKind;
  reason: string;
  /** 本人に見せる 1 行（summarizeInput。200 文字で切ってある）。許可の根拠にはしない */
  command: string;
  /** ガードが止めたときの道具の名前と、入力そのもの（許可の根拠になる。無いものは、許可を出さない） */
  tool?: string;
  input?: Record<string, unknown>;
  /**
   * 許可の対象にできるか。Bash の固定した単純な 1 コマンドで（isGrantableCall）、許可できる種類で、かつ、その種類の規則を外した判定が allow になる（ほかの規則に触れない）ときだけ true
   */
  grantable?: boolean;
  /** 分身が、試す前に確認を求めた操作（core/permission-requests.ts）。止められた操作ではない */
  requested?: boolean;
}

/** 本人の許可を、ガードが 1 回の呼び出しに使うための口（core/grants.ts の GrantSession） */
export interface GrantGate {
  /**
   * 道具の名前と入力が、渡された許可の 1 件と完全に同じで、まだ使っていなければ、使用済みを記録してから true を返す。
   * 使用済みを残せなかったときは false（通さない）。同じ tool_use id の 2 回目（フックと canUseTool）は、消費せずに true
   */
  use(req: {
    tool: string;
    input: Record<string, unknown>;
    kind: EscalationKind;
    toolUseId: string;
  }): boolean;
}

/** 入力の複製。JSON にできない入力は undefined（許可の根拠にしない） */
function snapshot(
  input: Record<string, unknown>,
): Record<string, unknown> | undefined {
  try {
    return JSON.parse(JSON.stringify(input)) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/**
 * 呼び出し 1 件の判定と、許可の対象にできるか。止められた呼び出し（createDenialRecorder）と、分身が先に確認を求めた操作
 * （core/permission-requests.ts）が、同じこの 1 つを通る（先に求めた操作だけ別の基準で許可の対象にする、ということが無いように）。
 * 通常の判定が「本人の確認が要る（許可できる種類）」という拒否のときだけ、許可の対象になりうる。
 * その種類の規則を外してもなお拒否なら（複合コマンドが別の規則にも触れる）、対象にしない
 */
export function judge(
  tool: string,
  input: Record<string, unknown>,
  ctx: GuardContext,
): {
  decision: GuardDecision;
  /** 止めた時点の入力の複製。JSON にできない入力は undefined */
  copy?: Record<string, unknown>;
  grantable: boolean;
} {
  const decision = decide(tool, input, ctx);
  if (decision.behavior === 'allow') return { decision, grantable: false };
  const kind = decision.escalation;
  const copy = snapshot(input);
  // 許可の対象は、Bash の固定した単純な 1 コマンドだけ。MCP とそのほかの道具は、種類が許可できても対象にしない
  const grantable =
    copy !== undefined &&
    kind !== undefined &&
    isPermittable(kind) &&
    !ctx.readOnly &&
    isGrantableCall(tool, copy) &&
    decideIgnoring(tool, input, ctx, kind).behavior === 'allow';
  return { decision, ...(copy ? { copy } : {}), grantable };
}

/**
 * ガードの判定を、拒否の記録つきで行う。canUseTool と PreToolUse フックの両方から呼ぶ。
 * 同じ tool_use id は 1 回だけ記録する（フックが先に拒否しても、後から canUseTool に来ても重複しない）。
 */
export function createDenialRecorder(
  ctx: GuardContext,
  onDenied: (
    tool: string,
    input: Record<string, unknown>,
    d: Extract<GuardDecision, { behavior: 'deny' }>,
  ) => void,
  /** 本人が許可した呼び出し。レビュアー（readOnly）には使わない */
  grants?: GrantGate,
) {
  const blocked: BlockedOperation[] = [];
  const seen = new Set<string>();
  /** 本人の確認が要る拒否の番号（1 始まり）。分身に伝え、最後の出力で説明を結びつけてもらう */
  const numbers = new Map<string, number>();
  const check = (
    tool: string,
    input: Record<string, unknown>,
    toolUseId: string,
  ): GuardDecision => {
    const { decision: d, copy, grantable } = judge(tool, input, ctx);
    if (d.behavior === 'allow') return d;
    const kind = d.escalation;
    if (grantable && kind && grants?.use({ tool, input, kind, toolUseId }))
      return { behavior: 'allow' };
    if (seen.has(toolUseId)) return d;
    seen.add(toolUseId);
    onDenied(tool, input, d);
    if (kind) {
      blocked.push({
        kind,
        reason: d.reason,
        command: summarizeInput(tool, input),
        tool,
        // 入力そのもの（後で書き換わっても、止めた時点の値を残す）
        ...(copy ? { input: copy } : {}),
        grantable,
      });
      numbers.set(toolUseId, blocked.length);
    }
    return d;
  };
  return {
    check,
    blocked,
    numberOf: (toolUseId: string) => numbers.get(toolUseId),
  };
}
