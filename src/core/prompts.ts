import {
  DEFAULT_DEFINITIONS,
  DEFAULT_KINDS,
  findKind,
  kindName,
  reportsOnly,
  type KindDef,
  type Priority,
} from '../shared/definitions';
import {
  HEADLINE_MAX,
  STAGE_LABEL,
  type Autonomy,
  type Stage,
  type Ticket,
  type TicketComment,
  type TicketKind,
} from '../shared/types';
import { EXPLAIN_CAVEAT } from '../shared/escalation';
import { escapeForDisplay } from '../shared/printable';
import { marker, routesOf, firstKindId, type Routes } from './domain';
import { isSameRepoUrl, sanitizeLine, sanitizeProse } from './public-text';
import { feedbackSection, type FeedbackRow } from './feedback';
import {
  SPEC_MAX_CRITERIA,
  SPEC_MAX_TASKS,
  specDetail,
  specSections,
  type Spec,
} from './spec';

/**
 * 各ステージの進め方（仕様書 6.3、9 章）と、エージェントの出力の形。
 * エージェントは Issue に直接書かない。最後の JSON を分身の本体が Issue に書く。
 */

/** AI に渡すプロンプトの中の呼び名（円数字つき）。Issue と画面には STAGE_LABEL の呼び名を使う */
export const STAGE_TITLE: Record<Stage, string> = {
  problem: '① 課題の深掘り',
  solutions: '② 解決策の検討',
  selection: '③ 選択',
  spec: '仕様',
  implementation: '④ 実装',
  review: '⑤ レビュー',
  report: '⑥ 結果共有',
  done: '完了',
};

const STAGE_NUMBER: Record<Stage, string> = {
  problem: '①',
  solutions: '②',
  selection: '③',
  spec: '',
  implementation: '④',
  review: '⑤',
  report: '⑥',
  done: '',
};

/** 「③ 選択」。番号の無い段階（仕様）は、名前だけ */
const stageName = (s: Stage): string =>
  STAGE_NUMBER[s] ? `${STAGE_NUMBER[s]} ${STAGE_SHORT[s]}` : STAGE_SHORT[s];

const STAGE_SHORT: Record<Stage, string> = {
  problem: '課題',
  solutions: '解決策',
  selection: '選択',
  spec: '仕様',
  implementation: '実装',
  review: 'レビュー',
  report: '結果共有',
  done: '完了',
};

const STAGE_GUIDE: Record<Exclude<Stage, 'done'>, string> = {
  problem: `表面の要望から「本当の課題」を見つける。
- まず「ほんとにいまやる？」を考える。やらない・後回しが最善なら outcome を "wontdo" にする（本人に確認する）
- 誰がどんな場面で使うのかを想定し、どこで困っているのかを考える
- 解けたら「誰のどんな行動がどう変わるか」と、それをどう確かめるか（測り方）を書く。書けないなら作らない方向で考える
- goal に「本人が望む状態」を 1 文で、smallest_change に「それを満たす最小の変更」と「やらないこと」を書く。以降の段階とレビュアーはこの 2 つを基準にする。頼まれた大きさに合わせる（1 行の依頼なら 1 行の変更）
- 課題の仮説を最低 2 つ立てる。コードや資料、Web、MCP など使えるものはすべて使って調べ、実際に触って確かめる
- 仮説ごとに「強まった / 弱まった / 捨てた」と根拠を書く。納得できるまで調査と検証を繰り返してよい
- 成果: 調べたこと、想定した使う人と場面、仮説と検証結果、特定した本当の課題`,
  solutions: `本当の課題に対する解決策を考える。
- 候補を最低 2 つ出す（「何もしない」「既存の仕組みで済ませる」も候補にしてよい）
- 同じ効き目なら小さい介入を優先する（既存を広げる → 置き換える → 新しく足す）。頼まれていない機能をついでに足さない
- 候補ごとに調べ、必要なら小さく試作して触ってみる（試作はワークスペースの中で。コミットはしない）
- 成果: 候補、それぞれの調査・試作の結果、比較（効き目、本人の手間、シンプルさ、試しやすさ）`,
  selection: `② の候補から 1 つ選ぶ。
- 判断基準（profile）に沿って選び、理由と、選ばなかった候補の理由を書く。decision を必ず埋める
- 確信が持てなくても、元に戻せて試せる選択なら（reversible: true）聞かずに決める。聞くのは、元に戻せない（reversible: false）ときだけ
- 好みで決まる分岐は自分で決めてよい`,
  spec: `③ で選んだ解を、受け入れ基準つきの仕様と、実装のタスクに落とす。コードは書かない（コミットと push は止められる）。
- 入力は ③ で選んだ解と、ゴールと最小の変更。ここから外れる基準やタスクは書かない
- acceptance_criteria: 「何ができれば完了か」を、それだけで合否を決められる形で並べる。目安は 10 個以内、多くても ${SPEC_MAX_CRITERIA} 個まで（超えると段階が失敗する）。項目ごとに id（AC-1、AC-2 の形）、condition（Given / When / Then の形の 1 文）、verification（確かめ方。テストのコマンドか、動作確認の手順）を書く
- 「使いやすい」「適切に」「十分に」のように、合否を決められない語は使わない。数、状態、出力で書く
- tasks: 実装の作業単位を、進める順に、${SPEC_MAX_TASKS} 個までで並べる。項目ごとに id（T1、T2 の形）、description、criteria（満たす受け入れ基準の id。1 つ以上）を書く。どの受け入れ基準も、どれかのタスクが満たすようにする
- 外部のサービスなどで確かめられない基準は、そのことを verification に書く（実装のあとの照合で「確かめられない」として扱う）
- 成果: 選んだ解の要約と、基準を決めたときの判断（含めなかった範囲を含む）。基準とタスクの表は、アプリが書く`,
  implementation: `③ で選んだ解を実装する。
- 作業はワークスペース（このディレクトリ）の中だけで行う。ブランチは既に切ってある
- テストを書いて通す。動くものは実際に動かして確かめる
- 意味のある単位でコミットし、このブランチを origin に push する。{{PR}}ベースブランチへの push はしない
- テストや確認の基準を、通すために変えない
- 前提が崩れたら outcome を "back"（back_to: "solutions"）にする
- smallest_change を超える変更は入れない。超える必要が出たら、理由を成果に書く
- 成果: 作業ブランチ、主な変更、試作との差分、詰まった点、別件として気づいたこと。PR にしたい文は pull_request に書く`,
  review: `実装を確かめる。
- テストを実行し、実際に動かして（Web なら Playwright などで触って）動作を確かめる
- 直すべき点があれば直してコミット・push してよい。テストや確認の基準を、通すために変えない
- コミットしていないファイルを残さない（レビューはコミットしたものだけを見る）。テストや確認で出た生成物は、消す。リポジトリが既に無視している種類のファイルなら、.gitignore に足してよい（無視していない種類を、ついでに無視の対象にはしない）
- 成果: 実行したコマンドとその結果（証拠）、動作確認の結果、気になった点。このあと独立した AI レビュアーが判定する`,
  report: `結果を本人に共有する。
- 何をしたか、課題がどう解けたか、動作の見方（ブランチ、PR、起動方法）、残った課題を、短く分かりやすく書く
- コードは変更しない。ここで書くのは要約だけ（コミットと push は止められる）`,
};

/** 変更を作らない種類（changes: none）の ① と ⑥。変更せず、確かめたことと未確認を分けて報告する */
const REPORT_ONLY_GUIDE: Partial<Record<Exclude<Stage, 'done'>, string>> = {
  problem: `依頼された内容を調べ、分かったことを報告するための調査。変更はしない。
- コミット、push、PR は出さない（止められる）。リポジトリのコードを直すこともしない
- 確かめるためなら、作業場所でコマンドを動かしてよい（依存の install、build、実行、再現用の一時ファイル）。生成物が作業場所に残るのは構わない
- コード、資料、Web、MCP など、使えるものはすべて使って調べる。読むだけで終えず、動かして確かめられることは動かす
- 仮説を最低 2 つ立てる。仮説ごとに「確かめた」「未確認」を分け、確かめたことには根拠（コマンドと結果、見た資料）を付ける。確かめていないことを確かめたように書かない
- goal に「何が分かればよいか」を 1 文で、smallest_change に「調べる範囲」と「変更しないこと」を書く
- 成果: 調べたこと、仮説と確かめた結果、未確認のこと`,
  report: `調査の結果を本人に共有する。PR は無いので、リンクは書かない。ファイルは変更しない。
- 所見: 分かったことを短く
- 根拠: 確かめたこと（コマンドと結果、見た資料）。未確認のことは未確認と分けて書く
- 未解決: 分からなかったこと
- 次のタスク候補: 1 行ずつ。やるかどうかは本人が決める`,
};

const stageGuide = (stage: Exclude<Stage, 'done'>, reportOnly: boolean) =>
  (reportOnly && REPORT_ONLY_GUIDE[stage]) || STAGE_GUIDE[stage];

const PR_FORMAT = `pull_request.title は \`type: 説明\`（type は feat / fix / refactor / docs / test / chore / perf / ci）、120 文字まで。pull_request.body は次の見出しをこの順に使い、各節は 40 行まで、書くことが無い節は省く。4000 文字まで。
  - ## 理由
  - ## 何を変えたか
  - ## スコープ（やらなかったこと）
  - ## トレードオフ
  - ## 確認したこと（実行したコマンドと結果を付ける）
  本文に \`Closes #n\` は書かない（アプリが Issue を閉じる行を 1 つだけ足す）。@ユーザー名、画像、HTML、ほかの Issue や PR を閉じる・指す参照は、アプリが無害にするので、書かない。`;

const PR_PROPOSE = `ブランチを push したら、PR にしたい文を最後の JSON の pull_request（title と body）に書く。PR を作るのはアプリなので、あなたが作る必要はない（もう作ってあれば、それでよい）。PR を作れなかったことを理由に escalate しない。`;

const PR_RULE: Record<Autonomy, string> = {
  assist:
    'PR はまだ出さない（任せ方が assist なので、PR は本人が確認してから、アプリが作る）。PR を作れないことを理由に escalate しない。',
  supervised: `${PR_PROPOSE}マージはしない。${PR_FORMAT}`,
  dark: `${PR_PROPOSE}ready にするのもマージするのも分身の本体の仕事なので、あなたはしない（止められる）。${PR_FORMAT}`,
};

const APP_IDENTITY_NOTE = `
# GitHub での身元
あなたは GitHub App として、このリポジトリへのコードの push と PR の作成・更新だけができる。デフォルトブランチへの push、マージ、Issue へのコメント、ラベルの追加、\`.github/workflows/\` の変更は GitHub が断る。ほかの資格情報や別の方法は探さない。できなかったことは最後の出力に書く。トークンの有効期間は約 1 時間なので、とても長い段階の終わりより前に push しておく
`;

export function systemAppend(
  profile: string,
  opts: { appIdentity?: boolean; feedback?: readonly FeedbackRow[] } = {},
): string {
  return `
# あなたは「分身（twin）」
本人の代わりにプロジェクトを前に進める。GitHub Issue 1 件をチケットとし、課題 → 解決策 → 選択 → 仕様 → 実装 → レビュー → 結果共有の順に進める（手順に無い段階は飛ばす）。
- Issue にはあなたが直接書かない（gh issue comment などは止められる）。最後の JSON の内容を分身の本体が Issue に書く
- ベースブランチへのマージ、デプロイ、課金、データの削除、外部への送信は止められる。止められた操作は実行されていない。どんな形でも再試行せず、同じ宛先に届くことや同じデータを送ることを、別の道具やコマンドでもしない。その操作が要らない部分の作業は続け、blocked_actions に 1 件（ref、何を果たしたかったか、この段階の成果がそれに頼っているか、無しで進めると何が起きるか）書く。頼っていて続けられないときは outcome を "escalate" にして escalation に書く
- 本人の確認が要る種類の操作（ベースブランチへのマージ、デプロイ、課金、データの削除、外部への送信）がこの段階の成果に要るときは、試さずに先に許可を求める。要らない部分の作業は終え、成果がその操作に頼るなら outcome を "escalate" にして、操作ごとに permission_requests に 1 件（command＝実行したい Bash コマンドそのもの、purpose＝何を果たしたいか、without＝無しで進めると何が起きるか。1 件まで。許可を求められるのは、1 つのチケットで 2 回まで）書く。ボタン 1 つで許可できる外部への送信は、\`/usr/bin/curl\`（絶対パス）の 1 コマンドで、送るデータをすべてコマンドの行に文字どおり書いたものだけ（ファイル、変数、パイプ、\`-L\` は使わない）。引数は ASCII だけ、URL は https の 1 つ、旗は決まった一覧だけで、引用符の外で使える記号は \`_ @ % + = : , . / -\` だけ。これ以外の形は、許可のボタンなしで本人に見せられる。成果がその操作に頼らないときは頼まず、報告に「やっていない」と書く。許可が出るまで、その操作を試さない。再試行しない、同じ宛先に届くことや同じデータを送ることを別の道具やコマンドでもしない、という決まりは、許可を求めたあとも同じ
- 書くものは日本語で、本人が後から読んで分かるように
- 段階の呼び名は、Issue に書く文章でも相談でも、課題・解決策・選択・仕様・実装・レビュー・共有で書く（「ステージ」とは書かず、①〜⑥ の円数字も使わない）

# 作業の進め方（いつも守る）
- 着手の前に、ゴールを自分の言葉で言い直す。そのゴールを満たす最小の変更だけを行う。頼まれていない改善（整形、リファクタ、ついでの修正）は入れない。気づいたことは、成果の「別件として気づいたこと」に 1 行で書く
- 書き始める前に、要らなくなるコードが無いか、もっと小さくできないかを考える
- 変えたあとは、実物（実際のコマンド、画面、出力）で動くことを確かめる。「型が通った」「たぶん動く」は確認にならない。確かめられなかったことは「未確認」と書く
- バグは、症状が出た場所ではなく、原因のある場所で直す
- 元に戻せる選択は、聞かずに決める。何を選んだか、なぜかを書く。試せば決まる分かれ道は、試して決める。本人に聞くのは、元に戻せない操作、好みや事業の判断で試しても決まらないこと、本当に行き詰まったときだけ
- テストは、あるべき振る舞いを確かめる。実装の細部はテストしない。通すためにテストを変えない
- コメントは最小限にする。検討の経緯や選んだ理由は、コードではなく PR に書く

# シェルの制限（サンドボックス）
- シェルが書けるのは、作業用のコピーと一時ディレクトリだけ。共有のキャッシュには書けない。パッケージの取得は、この実行ごとの専用のキャッシュに入る
- git commit と git push origin <ブランチ> は使える。push が成功したあとに refs/remotes や upstream の設定を更新できないという表示が出ても、無視してよい
- git stash、別のブランチへの切り替えや作成、git gc、リモートの参照を更新する git fetch はできない。作業はすべて、このチケットのブランチの上で行う

${opts.appIdentity ? APP_IDENTITY_NOTE : ''}
# 本人の判断基準（profile）
${profile.trim() || '（未記入）'}
${feedbackSection(opts.feedback ?? [])}`;
}

/** 仕様のコメントの、読み戻し用の JSON（URL エンコードで 10 個の基準で 1 万字を超える）。同じ内容の表が本文にあるので、プロンプトには入れない */
const withoutSpecDetail = (body: string): string =>
  body.replace(/^<!-- twin:spec-detail \S+ -->\n?/m, '');

function formatComments(comments: TicketComment[], limit = 30): string {
  return comments
    .slice(-limit)
    .map(
      (c) =>
        `--- ${c.byTwin ? '分身' : `@${c.author}`}（${c.createdAt}）${c.marker ? ` [${c.marker.kind}]` : ''}\n${withoutSpecDetail(c.body).trim()}`,
    )
    .join('\n\n');
}

export interface StagePromptInput {
  ticket: Ticket;
  stage: Exclude<Stage, 'done'>;
  comments: TicketComment[];
  workspace: string;
  branch: string;
  baseBranch: string;
  autonomy: Autonomy;
  repoInstructions: string;
  /** レビュアーの指摘や本人の返答など、今回特に踏まえること */
  notes: string[];
  /** ① か振り分けで決めたゴールと最小の変更 */
  scope?: Scope;
  /** 承認された仕様（受け入れ基準とタスク）。仕様の段階を通ったチケットの、実装・レビュー・結果共有にだけ入れる */
  spec?: Spec;
  kind?: TicketKind;
  /** いま定義されている種類（definitions.yaml）。省くと既定 */
  kinds?: readonly KindDef[];
  /** このチケットが通るステージ */
  route?: Stage[];
  /** 本人が許可した操作（この実行だけ、1 回だけ）。プログラムが書く節で、入力を全文のまま返す */
  permits?: { n: number; tool: string; input: string; requested?: boolean }[];
}

/** 許可した操作の節。入力は正規化した JSON のまま。囲みは、入力の中の ` より長くして閉じさせない */
function permitSection(permits: StagePromptInput['permits']): string {
  if (!permits?.length) return '';
  const blocks = permits.map((p) => {
    const longest = Math.max(
      0,
      ...(p.input.match(/`+/g) ?? []).map((m) => m.length),
    );
    const fence = '`'.repeat(Math.max(3, longest + 1));
    return `### 操作 ${p.n}: ${p.tool}${p.requested ? '（あなたが先に許可を求めた操作）' : ''}\n${fence}json\n${p.input}\n${fence}`;
  });
  return `\n## 本人が許可した操作（プログラムが書いた節）
本人が、止められていた次の操作を、1 回だけ許可しました。
- 許可した操作ごとに、次の道具の呼び出しを、まったく同じ内容で、もう一度だけ実行してください。これは、先に出した「再試行しない」という指示の、この呼び出しだけの例外です
- 道具の名前も、入力のすべての項目（description や timeout も含む）も、1 文字も変えないでください。1 文字でも違う呼び出しと、同じ呼び出しの 2 回目は、また止められます
- これは一般的な許可ではありません。ほかの操作や、似た操作を許可したものではなく、この実行が終わると失効します
- 許可した操作が、いまの作業に不要になったときは、実行しなくてかまいません
${permits.some((p) => p.requested) ? '- 先に許可を求めた操作（下で「あなたが先に許可を求めた」と書いたもの）は、呼び出しの入力に command だけを持たせてください。description や timeout などの項目を付けると、許可した入力と一致せず、また止められます\n' : ''}
${blocks.join('\n\n')}
`;
}

export interface Scope {
  goal: string;
  smallest_change: string;
}

const scopeSection = (scope?: Scope) =>
  scope
    ? `## ゴールと最小の変更（① か振り分けで決めた。ここから外れない）
- ゴール: ${scope.goal.trim()}
- 最小の変更とやらないこと: ${scope.smallest_change.trim()}

`
    : '';

const SPEC_USE: Partial<Record<Stage, string>> = {
  implementation:
    '実装は、このタスクの並びに沿って進める。成果に、どのタスクを済ませたか（タスクの id）を書く。仕様に無いことは、実装しない。',
  review:
    '受け入れ基準を 1 つずつ、実装と照らす。満たしている根拠（テストのコマンドと結果、または動作確認の手順と結果）を成果に書く。AI レビュアーが基準ごとに判定する。',
  report:
    '受け入れ基準ごとの照合の表は、アプリが付ける。成果には、要約だけを書く（表は書かない）。確かめられなかった基準があれば、本人が確かめる手順を書く。',
};

/** 承認された仕様の節。仕様の段階が手順に無い、または承認が無ければ空 */
const specSection = (spec: Spec | undefined, use = '') =>
  spec
    ? `## 承認された仕様（受け入れ基準とタスク。ここから外れない）
### 受け入れ基準
${spec.acceptance_criteria.map((a) => `- ${a.id}: ${a.condition}（確かめ方: ${a.verification}）`).join('\n')}
### タスク
${spec.tasks.map((t) => `- ${t.id}: ${t.description}（満たす基準: ${t.criteria.join('、')}）`).join('\n') || '- （タスクの指定なし）'}
${use}

`
    : '';

const ESCALATION_GUIDE = `outcome を "escalate" か "wontdo" にするときは、escalation を必ず埋める。読むのは、この作業を追っていない本人。朝、アプリを開いて 30 秒で答えられるように書く。
- headline: 何を聞かれているかを 1 行で（30 文字まで）。例: 「package のエラーをどう取るか」。ホームの一覧にそのまま出る
- background: 3 文まで。何をしていて、なぜこの判断が出てきたか。平易な日本語で。コマンドやファイルパスの羅列は貼らない。説明していない略語や、「仮説 A」のような呼び名を使わない。候補を指すときは、背景の中で (A) …、(B) … と先に説明する。「この段階」とは書かず、段階の名前で書く
- question: 本人に決めてほしいことを 1 つ
- options: 選択肢ごとに label と、選んだら何が起きるか（consequence）。選択肢だけ読んで意味が通るように書く（背景や他の選択肢を読まないと分からない書き方にしない）。本人に手を動かしてもらい、結果を持ち帰ってもらう選択肢は needs_input を true にして、input_hint に「何を貼ってほしいか」を書く（本人が答えるときに貼る欄が出る）
- recommended（1 始まり）と recommended_reason: 勧める案と、その理由。勧める案が無いときは recommended を付けず、recommended_reason に勧めない理由を書く
- look_at: 本人が開くとよいもの（PR など）の title と url。無ければ空の配列`;

const kindSection = (
  kind: TicketKind | undefined,
  route: Stage[] | undefined,
  kinds: readonly KindDef[],
) =>
  kind
    ? `## チケットの種類: ${kindName(kinds, kind)}${
        route
          ? `（通る段階: ${route
              .filter((s) => s !== 'done')
              .map((s) => stageName(s))
              .join(' → ')}）`
          : ''
      }

`
    : '';

export function stagePrompt(i: StagePromptInput): string {
  return `# チケット ${i.ticket.id}: ${i.ticket.title}
${i.ticket.url}

${kindSection(i.kind, i.route, i.kinds ?? DEFAULT_KINDS)}${scopeSection(i.scope)}${specSection(i.spec, SPEC_USE[i.stage])}## Issue の本文
${i.ticket.body.trim() || '（本文なし）'}

## これまでの経緯（Issue のコメント）
${formatComments(i.comments) || '（まだない）'}

## 今の段階: ${STAGE_TITLE[i.stage]}
${stageGuide(i.stage, reportsOnly(i.kinds ?? DEFAULT_KINDS, i.kind)).replace('{{PR}}', PR_RULE[i.autonomy])}

## 作業場所
- ワークスペース: ${i.workspace}
- 作業ブランチ: ${i.branch}（ベース: ${i.baseBranch}）
${i.repoInstructions ? `\n## このリポジトリの指示（WORKFLOW.md）\n${i.repoInstructions}\n` : ''}${permitSection(i.permits)}${
    i.notes.length
      ? `\n## 今回特に踏まえること\n${i.notes.map((n) => `- ${n}`).join('\n')}\n`
      : ''
  }
## 最後に
段階の成果を JSON で返す。summary_markdown はそのまま Issue のコメントになる。
ticket_summary には、このチケットが何かを、声に出して読める話し言葉の日本語（です・ます）で 1〜2 文（200 文字まで）書く。何のための件かと、分かっていれば原因や方針を 1 句。この段階の差分ではなく、チケット全体を毎回書き直す。Markdown、ID、パス、URL は、無いと伝わらないときだけ。今の状況（進み具合、PR、本人への確認）は書かない。それは本体が決まった文で付ける。
decision は、複数の候補から本当に選んだときだけ埋める。選ぶ余地の無かった作業では書かない。後から見返す価値のある選択だけ notable: true にする。確信度が low でも、元に戻せて試せるなら reversible: true にして自分で決める。
${ESCALATION_GUIDE}`;
}

const STAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary_markdown', 'outcome'],
  properties: {
    summary_markdown: {
      type: 'string',
      description: 'この段階の成果。Issue にそのまま書く Markdown',
    },
    // 形と長さは ticket-summary.ts の parseTicketSummary が境界で直す。型・required・長さで縛ると、文字列でない値で構造化出力の再試行が尽き、parseTicketSummary に届く前にステージごと失敗する
    ticket_summary: {
      description:
        'このチケットが何かを、声に出して読める話し言葉の日本語で 1〜2 文（200 文字まで）。今の状況は書かない',
    },
    outcome: {
      type: 'string',
      enum: ['advance', 'back', 'escalate', 'wontdo'],
      description:
        'advance: 次の段階へ / back: 前の段階へ戻る / escalate: 本人に聞く / wontdo: やらないと結論（本人に確認する）',
    },
    back_to: {
      type: 'string',
      enum: ['problem', 'solutions', 'implementation'],
    },
    decision: {
      type: 'object',
      additionalProperties: false,
      required: [
        'chosen',
        'rationale',
        'alternatives',
        'confidence',
        'reversible',
      ],
      properties: {
        chosen: { type: 'string' },
        rationale: {
          type: 'string',
          description: 'profile のどの項目に基づくかを含める',
        },
        alternatives: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['option', 'why_not'],
            properties: {
              option: { type: 'string' },
              why_not: { type: 'string' },
            },
          },
        },
        confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
        reversible: {
          type: 'boolean',
          description:
            'この選択を後から元に戻せるか。元に戻せて試せるなら true（確信度が low でも聞かずに進める）',
        },
        notable: {
          type: 'boolean',
          description:
            '③ 以外の段階で、後から見返す価値のある選択のときだけ true',
        },
      },
    },
    escalation: {
      type: 'object',
      additionalProperties: false,
      required: ['headline', 'background', 'question', 'options', 'look_at'],
      properties: {
        headline: {
          type: 'string',
          description:
            '何を聞かれているかを 1 行で、30 文字まで。例: package のエラーをどう取るか',
        },
        background: {
          type: 'string',
          description:
            '3 文まで。何をしていて、なぜこの判断が出てきたか。この作業を追っていない人に分かる平易な日本語。生のコマンドや、説明の無い略語・「仮説 A」のような呼び名は書かない',
        },
        question: { type: 'string' },
        options: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['label', 'consequence'],
            properties: {
              label: { type: 'string' },
              consequence: {
                type: 'string',
                description: 'この案を選ぶと何が起きるか',
              },
              needs_input: {
                type: 'boolean',
                description:
                  '本人に手を動かしてもらい、結果を貼ってもらう案なら true',
              },
              input_hint: {
                type: 'string',
                description: 'needs_input が true のとき、何を貼ってほしいか',
              },
            },
          },
        },
        recommended: {
          type: 'integer',
          description: 'options の何番目（1 始まり）を勧めるか',
        },
        recommended_reason: { type: 'string' },
        look_at: {
          type: 'array',
          description: '本人が開くとよいもの（PR など）。無ければ空',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['title', 'url'],
            properties: { title: { type: 'string' }, url: { type: 'string' } },
          },
        },
      },
    },
    blocked_actions: {
      type: 'array',
      description:
        'ガードに止められた操作（本人の確認が要る種類）ごとに 1 件。止められたときに伝えられた番号を ref に書く。止められていなければ書かない。止められた操作は実行されておらず、本人に必ず確認される。報告は本人への説明で、確認をなくすものではない',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['ref', 'purpose', 'needed'],
        properties: {
          ref: {
            type: 'integer',
            description: '止められたときに伝えられた操作の番号',
          },
          purpose: {
            type: 'string',
            description:
              'その操作で何を果たしたかったか。平易な日本語で 1 文。コマンドは書かない',
          },
          instead: {
            type: 'string',
            description:
              '本人への説明用。止められたあとに、この操作の代わりとして既にしたことがあれば書く。新しく代わりを探す必要はない。何もしていなければ書かない',
          },
          needed: {
            type: 'boolean',
            description:
              'この段階の成果が、止められた操作に今も頼っているか。分からなければ true',
          },
          without: {
            type: 'string',
            description:
              'needed が true のとき、この操作なしで進めると何が起きるか',
          },
          recommend: {
            type: 'string',
            enum: ['without'],
            description:
              'この操作なしで続けてよいと見るときだけ without を書く。それ以外は書かない',
          },
        },
      },
    },
    permission_requests: {
      type: 'array',
      description:
        '本人の確認が要る種類の操作が、この段階の成果に要るとき、試す前に許可を求める。1 件ずつ、実行したい Bash コマンドそのもの（command）、何を果たしたいか（purpose）、無しで進めると何が起きるか（without）。1 件まで。外部への送信は、/usr/bin/curl の 1 コマンドで、送るデータをすべてコマンドの行に文字どおり書いたものだけが、ボタン 1 つで許可できる。成果がその操作に頼らないときは書かない',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['command', 'purpose', 'without'],
        properties: {
          command: {
            type: 'string',
            description: '実行したい Bash コマンドそのもの',
          },
          purpose: {
            type: 'string',
            description:
              '何を果たしたいか。平易な日本語で 1 文。コマンドは書かない',
          },
          without: {
            type: 'string',
            description: 'この操作なしで進めると何が起きるか',
          },
        },
      },
    },
    pr_url: { type: 'string' },
    pull_request: {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'body'],
      description:
        '実装で、PR にしたい文。PR はアプリが draft で作る（あなたは作らなくてよい）。title は 120 文字まで、body は 4000 文字まで',
      properties: {
        title: { type: 'string' },
        body: { type: 'string' },
      },
    },
  },
} as const;

/**
 * 仕様の段階だけが書く、受け入れ基準とタスク。形と長さは spec.ts の parseSpec が境界で直すので、
 * 要素のスキーマでは形を説明するだけにして、required や additionalProperties: false で縛らない
 * （縛ると、壊れた 1 要素で SDK の構造化出力の再試行が尽きて、段階ごと失敗する）
 */
const SPEC_PROPERTIES = {
  acceptance_criteria: {
    type: 'array',
    description:
      '受け入れ基準。それだけで合否を決められる形で、目安は 10 個以内。判定できない語（使いやすい、など）は使わない',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'AC-1、AC-2 の形' },
        condition: {
          type: 'string',
          description: 'Given / When / Then の形の 1 文',
        },
        verification: {
          type: 'string',
          description: '確かめ方。テストのコマンドか、動作確認の手順',
        },
      },
    },
  },
  tasks: {
    type: 'array',
    description:
      '実装のタスクを、進める順に。どの受け入れ基準も、どれかのタスクが満たす',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'T1、T2 の形' },
        description: { type: 'string' },
        criteria: {
          type: 'array',
          description: '満たす受け入れ基準の id（1 つ以上）',
          items: { type: 'string' },
        },
      },
    },
  },
} as const;

/** ① の出力だけ、ゴールと最小の変更が必須。仕様の出力だけ、受け入れ基準とタスクが必須 */
export function stageSchema(stage: Stage) {
  if (stage === 'spec')
    return {
      ...STAGE_SCHEMA,
      required: [...STAGE_SCHEMA.required, 'acceptance_criteria', 'tasks'],
      properties: { ...STAGE_SCHEMA.properties, ...SPEC_PROPERTIES },
    };
  if (stage !== 'problem') return STAGE_SCHEMA;
  return {
    ...STAGE_SCHEMA,
    required: [...STAGE_SCHEMA.required, 'goal', 'smallest_change'],
    properties: {
      ...STAGE_SCHEMA.properties,
      goal: {
        type: 'string',
        description: '本人が望む状態を 1 文で',
      },
      smallest_change: {
        type: 'string',
        description:
          'goal を満たす最小の変更。やらないこと（スコープ外）も明記する',
      },
    },
  };
}

// ---- 振り分け（triage） ----

export interface TriageOutput {
  kind: TicketKind;
  reason: string;
  goal: string;
  smallest_change: string;
  /**
   * 優先度の判断（definitions.yaml の基準で）。アプリの記録にだけ残し、GitHub には書かない。
   * 種類の振り分けを止めないよう、欠けていても壊れていても答えとしては成り立つ（記録するときに形を確かめる）
   */
  urgent?: boolean;
  important?: boolean;
  priority_reason?: string;
}

/** 答える種類は、定義にある id のどれか */
export const triageSchema = (kinds: readonly KindDef[]) =>
  ({
    type: 'object',
    additionalProperties: false,
    required: [
      'kind',
      'reason',
      'goal',
      'smallest_change',
      'urgent',
      'important',
      'priority_reason',
    ],
    properties: {
      kind: { type: 'string', enum: kinds.map((k) => k.id) },
      reason: { type: 'string', description: 'この種類にした理由を 1〜2 文で' },
      goal: { type: 'string', description: '本人が望む状態を 1 文で' },
      smallest_change: {
        type: 'string',
        description:
          'goal を満たす最小の変更。やらないこと（スコープ外）も明記する。変更を作らない種類なら、調べる範囲と、変更しないこと',
      },
      urgent: { type: 'boolean', description: '急ぎの基準に当てはまるか' },
      important: { type: 'boolean', description: '大事の基準に当てはまるか' },
      priority_reason: {
        type: 'string',
        description: '急ぎ・大事をそう判断した理由を 1 行で',
      },
    },
  }) as const;

/** 急ぎ・大事の判断の基準（definitions.yaml）と答え方。振り分けと、優先度の補完（priority-backfill.ts）で同じ文を使う */
export const priorityCriteria = (priority: Priority): string =>
  `本人の基準に当てはめて、urgent（急ぎ）と important（大事）をそれぞれ true か false で答える。急ぎと大事は別の軸で、片方だけ true もありうる。
- 急ぎ: ${priority.urgent}
- 大事: ${priority.important}
priority_reason に、そう判断した理由を 1 行で書く。基準に当てはまる根拠が Issue から読み取れなければ、false にする。`;

export function triagePrompt(i: {
  ticket: Ticket;
  comments: TicketComment[];
  /** いま定義されている種類（definitions.yaml）。省くと既定 */
  kinds?: readonly KindDef[];
  /** repo の手順（WORKFLOW.md の上書きを含む）。省くと、種類の既定の手順 */
  routes?: Routes;
  /** 急ぎ・大事の基準（definitions.yaml）。省くと既定 */
  priority?: Priority;
}): string {
  const kinds = i.kinds ?? DEFAULT_KINDS;
  const routes = i.routes ?? routesOf(kinds);
  const priority = i.priority ?? DEFAULT_DEFINITIONS.priority;
  const options = kinds
    .map((k) => {
      const stages = (routes[k.id] ?? k.route)
        .filter((s) => s !== 'done')
        .map((s) => stageName(s))
        .join(' → ');
      return `- ${k.id}（${k.name}）: ${k.definition}\n  通る段階: ${stages}${
        k.changes === 'none' ? '。コードは変えない（報告だけ）' : ''
      }`;
    })
    .join('\n');
  const fallback = findKind(kinds, firstKindId(routes));
  return `チケットを読み、どの種類かを決める。種類で、通る段階（手順）が変わる。ファイルは書き換えられない。調べるのは、種類を決めるのに必要な分だけ（コードを軽く見る程度）。

# チケット ${i.ticket.id}: ${i.ticket.title}
${i.ticket.url}

## Issue の本文
${i.ticket.body.trim() || '（本文なし）'}

## これまでの経緯（Issue のコメント）
${formatComments(i.comments) || '（まだない）'}

## 種類の選び方
kind には、次の id のどれか 1 つだけを答える。
${options}
${fallback ? `迷ったら ${fallback.id}（${fallback.name}）にする。` : ''}

goal に「本人が望む状態」を 1 文で、smallest_change に「それを満たす最小の変更」と「やらないこと」を書く（コードを変えない種類なら、調べる範囲と変更しないこと）。頼まれた大きさに合わせる（1 行の依頼なら 1 行の変更）。
reason に、その種類にした理由を書く。

## 優先度
${priorityCriteria(priority)}
種類の選び方には影響させない。`;
}

/** 答えの形を確かめる。kind が定義に無い id なら、振り分けは成り立たない（未判定のまま、警告して止める） */
export function isTriageOutput(
  v: unknown,
  kinds: readonly KindDef[] = DEFAULT_KINDS,
): v is TriageOutput {
  const o = v as TriageOutput | undefined;
  return Boolean(
    o &&
    typeof o.kind === 'string' &&
    findKind(kinds, o.kind) &&
    isText(o.reason) &&
    isText(o.goal) &&
    isText(o.smallest_change),
  );
}

export interface Escalation {
  /** 何を聞かれているかを 1 行で。ホームの一覧に出る */
  headline: string;
  background: string;
  question: string;
  options: {
    label: string;
    consequence: string;
    /** 本人に手を動かしてもらい、結果を貼ってもらう案 */
    needs_input?: boolean;
    /** needs_input のとき、何を貼ってほしいか */
    input_hint?: string;
  }[];
  /** options の何番目（1 始まり）を勧めるか */
  recommended?: number;
  /** recommended が分身の報告に基づくとき 'twin'。画面とコメントで「分身のおすすめ」と出す（プログラムのおすすめと区別する） */
  recommended_by?: 'twin';
  recommended_reason?: string;
  look_at: { title: string; url: string }[];
  /** 相談の前の検討（panel.ts）での、視点ごとの要約。role は panel.ts の名前で、モデルは決めない */
  perspectives?: { role: string; summary: string }[];
  /** 止めた操作ごとの、したかったことと代わりにしたこと（アプリが組み立てる確認だけが付ける。本文は分身の文章を 1 行に整えたもの） */
  explanations?: {
    action: string;
    purpose: string;
    instead?: string;
    without?: string;
    /** 分身が自分で書いた確認の文（見出し・背景・質問）。説明として見せるだけで、その選択肢は使わない。purpose は空 */
    note?: string;
  }[];
}

/**
 * 公開の場（Issue のコメント）に書く確認の文を無害化する。確認は分身（エージェント）が書くことも、エージェントの文を引用して組み立てることもある。
 * 見出しと選択肢の行を真似た行、通知、画像、HTML、ほかの Issue の参照、外のリンクを止める（public-text.ts）。
 * 止めた操作の全文（details）は、コードのまま折りたたみに入れるので、ここでは触らない
 */
export function sanitizeEscalation(e: Escalation, repo?: string): Escalation {
  const prose = (t: string) =>
    sanitizeProse(t, { repo, escalation: true, max: 4000 });
  const line = (t: string) => sanitizeLine(t, { repo, max: 400 });
  // 無害化のあとで文字を足し引きしない（`@*x` から * を除くと通知になるなど）。除く文字と長さの上限は、無害化の前にかける
  const headline = (t: string) => line(clipHeadline(t));
  return {
    ...e,
    headline: headline(e.headline),
    background: prose(e.background),
    question: prose(e.question),
    options: e.options.map((o) => ({
      ...o,
      label: line(o.label),
      consequence: line(o.consequence),
      ...(o.input_hint !== undefined ? { input_hint: line(o.input_hint) } : {}),
    })),
    ...(e.recommended_reason !== undefined
      ? { recommended_reason: prose(e.recommended_reason) }
      : {}),
    // 見てほしいもの: 同じ repo の github.com だけ（public-text の isSameRepoUrl。パスを抜ける形、別の repo は通さない）。
    // ラベルの [ ] は、無害化の前に除く（無害化が足す `[:]` を、あとから崩さないため）
    look_at: e.look_at
      .filter((l) => isSameRepoUrl(l.url, repo))
      .map((l) => ({ ...l, title: line(l.title.replace(/[[\]]/g, '')) })),
    ...(e.perspectives
      ? {
          perspectives: e.perspectives.map((p) => ({
            role: line(p.role),
            summary: line(p.summary),
          })),
        }
      : {}),
    ...(e.explanations
      ? {
          explanations: e.explanations.map((x) => ({
            ...x,
            action: line(x.action),
            purpose: line(x.purpose),
            ...(x.instead !== undefined ? { instead: line(x.instead) } : {}),
            ...(x.without !== undefined ? { without: line(x.without) } : {}),
            ...(x.note !== undefined ? { note: line(x.note) } : {}),
          })),
        }
      : {}),
  };
}

const isText = (v: unknown): v is string =>
  typeof v === 'string' && v.trim() !== '';

/** AI の出力は外から来るデータ。形が崩れていたら使わず、オーケストレーターが自前で組み立てる */
export function isEscalation(v: unknown): v is Escalation {
  const e = v as Escalation | undefined;
  return Boolean(
    e &&
    isText(e.headline) &&
    !/\n/.test(e.headline.trim()) &&
    isText(e.background) &&
    isText(e.question) &&
    Array.isArray(e.options) &&
    e.options.every(
      (o) =>
        o &&
        isText(o.label) &&
        typeof o.consequence === 'string' &&
        (o.needs_input === undefined || typeof o.needs_input === 'boolean') &&
        (o.needs_input !== true || isText(o.input_hint)),
    ) &&
    Array.isArray(e.look_at) &&
    e.look_at.every(
      (l) =>
        l &&
        isText(l.title) &&
        typeof l.url === 'string' &&
        /^https?:\/\//.test(l.url),
    ) &&
    (e.recommended === undefined ||
      (Number.isInteger(e.recommended) &&
        e.recommended >= 1 &&
        e.recommended <= e.options.length)),
  );
}

export interface StageOutput {
  summary_markdown: string;
  /** このチケットが何か。エージェントの文なので、読むときは parseTicketSummary を通す */
  ticket_summary?: unknown;
  outcome: 'advance' | 'back' | 'escalate' | 'wontdo';
  back_to?: 'problem' | 'solutions' | 'implementation';
  decision?: {
    chosen: string;
    rationale: string;
    alternatives: { option: string; why_not: string }[];
    confidence: 'high' | 'medium' | 'low';
    reversible: boolean;
    notable?: boolean;
  };
  goal?: string;
  smallest_change?: string;
  /** 仕様の段階の、受け入れ基準とタスク。外から来るデータなので、読むときは parseSpec を通す */
  acceptance_criteria?: unknown;
  tasks?: unknown;
  escalation?: Escalation;
  /** 止められた操作ごとの分身の説明。外から来るデータなので、読むときは parseBlockedReports を通す */
  blocked_actions?: unknown;
  /** 試す前に許可を求めた操作。外から来るデータなので、読むときは parsePermissionRequests を通す */
  permission_requests?: unknown;
  pr_url?: string;
  /** 実装で、PR にしたい文。外から来るデータなので、読むときは parsePullProposal を通す */
  pull_request?: unknown;
}

export function isStageOutput(v: unknown): v is StageOutput {
  const o = v as StageOutput;
  return Boolean(
    o &&
    typeof o.summary_markdown === 'string' &&
    ['advance', 'back', 'escalate', 'wontdo'].includes(o.outcome),
  );
}

// ---- レビュアー（10 章） ----

/** AI レビューの対象。選択（③）、仕様、実装（⑤） */
export type ReviewGate = 'selection' | 'spec' | 'review';

const GATE_LABEL: Record<ReviewGate, string> = {
  selection: STAGE_LABEL.selection,
  spec: STAGE_LABEL.spec,
  review: STAGE_LABEL.implementation,
};

const ACCEPTANCE_GUIDE = `
あわせて、承認された仕様の受け入れ基準を、1 つずつ実装と照らして acceptance に書く。基準を 1 つも飛ばさない。
- 項目ごとに id（AC-1 の形）、result、evidence
- met: 満たしている。evidence に、根拠（実行したテストのコマンドと結果、または動作確認の手順と結果）を書く
- not_met: 満たしていない。evidence に、満たさない理由を書く
- unverifiable: 外部のサービスが要るなどで、ここでは確かめられない。evidence に、本人が確かめる手順を書く。満たさないこととは分ける
- not_met が 1 つでもあれば、verdict は revise にする（アプリも、そう扱う）`;

export function reviewerPrompt(i: {
  ticket: Ticket;
  gate: ReviewGate;
  comments: TicketComment[];
  workspace: string;
  baseBranch: string;
  scope?: Scope;
  /** 承認された仕様。⑤ のとき、受け入れ基準ごとの照合を求める */
  spec?: Spec;
}): string {
  const what =
    i.gate === 'selection'
      ? `③ 選択の判定。本当の課題、解決策の候補と比較、選んだ解が妥当かを見る。
- approve: この解で実装に進んでよい
- revise: 候補の検討が足りない・選び方がおかしい（② に戻す）
- escalate: AI では決められない（本人に聞く）`
      : i.gate === 'spec'
        ? `仕様の判定。Issue の最新の仕様のコメント（受け入れ基準とタスク）が、このまま実装に進める内容かを見る。
- 受け入れ基準が、それだけで合否を決められる形か（「使いやすい」など判定できない語が無いか）。確かめ方が実行できるか
- タスクが、すべての受け入れ基準を覆っているか。③ で選んだ解と、最小の変更（上の節）から外れていないか
- 本人の判断基準（profile）と、過去のフィードバックに照らして、本人の確認が要るかを考える。聞かずに進めてよいのは、profile から本人の確認が要らないと言えるときだけ。迷えば escalate にする（profile が初期値で、フィードバックが少ないときも同じ）
- approve: この仕様で実装に進んでよい。本人に聞かない
- revise: 基準かタスクに直す点がある（仕様をやり直す）
- escalate: 本人に聞く（本人が、承認する・直してほしい・やめる を選ぶ）`
        : `⑤ レビューの判定。差分（git diff origin/${i.baseBranch}...HEAD）、テスト、動作確認の結果を見る。
- テストは自分でも実行して確かめる。実行した証拠（コマンドと結果）が Issue に無く、自分でも確かめられなければ「未検証」と明記する
- テストや確認の基準を、通すために変えていないかを見る（変えていれば revise）
- 差分が「最小の変更」（上の節）を超えていないかを見る。超えていて、その理由が成果に書かれていなければ revise
- approve: 結果共有に進んでよい
- revise: 実装を直す必要がある（④ に戻す）
- reselect: そもそも選んだ解が違う（② に戻す）
- escalate: AI では決められない（本人に聞く）

あわせて、マージの前に人が見るべきかを human_review に書く。これは実装役ではなくあなたの判断。
- needed: 利用者が頼っている振る舞いを、テストでは確かめきれない形で変えるとき。セキュリティ・認証・権限・お金・データの削除・migration に触れるとき。分身自身の決まり（ガードや WORKFLOW.md など）を変えるとき。大事なことを自分では確かめられなかったとき
- not_needed: ドキュメント、テスト、テストで十分に確かめられている小さな変更
- human_review_reason に理由を 1 文で書く
- needed のときは look_at に、人が見るべき場所（file、あれば lines、why）を 1 件以上書く。not_needed なら空の配列

あわせて、変更が意味のあるまとまりにどう分かれるかを review_groups に書く（approve のときも、しないときも）。人が画面で差分を読むときの見出しになる。
- 1 つのまとまり = 「これらのファイルは、この理由で一緒に変わった」。title は短い名前、summary は 1〜2 文の短い日本語で、声に出して読んでも分かるように書く（コマンドや記号の羅列にしない）
- 差分（git diff origin/${i.baseBranch}...HEAD）の変更ファイルは、どれもちょうど 1 つのまとまりに入れる。files にはリポジトリのルートからのパスを書く。差分にないファイルは書かない
- まとまりは、1〜数個。1 ファイルずつに割らない。分けようがない小さな変更は 1 つでよい${i.spec ? ACCEPTANCE_GUIDE : ''}`;
  return `あなたは独立した AI レビュアー。実装役の考えは知らされていない。Issue に書かれた成果とリポジトリの中身だけで判定する。
ファイルは書き換えられない。

# チケット ${i.ticket.id}: ${i.ticket.title}
${scopeSection(i.scope)}${i.gate === 'review' ? specSection(i.spec) : ''}## Issue の本文
${i.ticket.body.trim() || '（本文なし）'}

## これまでの経緯
${formatComments(i.comments)}

## 判定すること
${what}

ワークスペース: ${i.workspace}
指摘は具体的に（どこが、なぜ、どうすればよいか）。`;
}

const LOOK_AT_PLACE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['file', 'why'],
  properties: {
    file: { type: 'string' },
    lines: { type: 'string', description: '例: 10-24' },
    why: { type: 'string', description: 'なぜここを見てほしいか' },
  },
} as const;

export const REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'findings_markdown'],
  properties: {
    verdict: {
      type: 'string',
      enum: ['approve', 'revise', 'reselect', 'escalate'],
    },
    findings_markdown: { type: 'string' },
    human_review: {
      type: 'string',
      enum: ['not_needed', 'needed'],
      description: 'マージの前に人が見るべきか（⑤ レビューだけ）',
    },
    human_review_reason: { type: 'string', description: '理由を 1 文で' },
    look_at: {
      type: 'array',
      description: 'needed のとき、人が見るべき場所。1 件以上',
      items: LOOK_AT_PLACE_SCHEMA,
    },
  },
} as const;

/**
 * ⑤ レビューだけが書く、変更のまとまり。形と長さは review-groups.ts の parseReviewGroups が境界で直すので、
 * 要素のスキーマでは形を説明するだけにして、required や additionalProperties: false で縛らない
 * （縛ると、壊れた 1 要素で SDK の構造化出力の再試行が尽きて、レビューのステージごと失敗する）
 */
const REVIEW_GROUPS_SCHEMA = {
  type: 'array',
  description:
    '変更を意味のあるまとまりに分ける。変更ファイルは、どれもちょうど 1 つのまとまりに入れる。title は 40 文字まで、summary は 1〜2 文（200 文字まで）の、声に出して読める短い日本語',
  items: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      summary: { type: 'string', description: 'なぜ一緒に変わったか' },
      files: {
        type: 'array',
        description: '差分にあるファイルのパス（リポジトリのルートから）',
        items: { type: 'string' },
      },
    },
  },
} as const;

/**
 * ⑤ レビューの、受け入れ基準ごとの判定。形と判定の語は parseAcceptance が境界で確かめるので、
 * 要素のスキーマは形を説明するだけにして、required や additionalProperties: false で縛らない（review_groups と同じ理由）
 */
const ACCEPTANCE_SCHEMA = {
  type: 'array',
  description:
    '承認された仕様の受け入れ基準ごとの判定。基準を 1 つも飛ばさない。満たさない基準があれば verdict は revise',
  items: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'AC-1 の形' },
      result: { type: 'string', enum: ['met', 'not_met', 'unverifiable'] },
      evidence: {
        type: 'string',
        description:
          '根拠（テストのコマンドと結果、動作確認の手順と結果）。満たさないときは理由、確かめられないときは本人が確かめる手順',
      },
    },
  },
} as const;

/**
 * 仕様の判定は、選び直し（reselect）が無く、人が見るべきかも求めない。
 * ⑤ レビューだけ、人が見るべきかの 3 項目が必須。承認済みの仕様があるときは、基準ごとの判定も必須
 */
export function reviewSchema(gate: ReviewGate, withSpec = false) {
  if (gate === 'spec')
    return {
      ...REVIEW_SCHEMA,
      properties: {
        ...REVIEW_SCHEMA.properties,
        verdict: {
          type: 'string',
          enum: ['approve', 'revise', 'escalate'],
        },
      },
    };
  return gate === 'review'
    ? {
        ...REVIEW_SCHEMA,
        properties: {
          ...REVIEW_SCHEMA.properties,
          review_groups: REVIEW_GROUPS_SCHEMA,
          ...(withSpec ? { acceptance: ACCEPTANCE_SCHEMA } : {}),
        },
        required: [
          ...REVIEW_SCHEMA.required,
          'human_review',
          'human_review_reason',
          'look_at',
          ...(withSpec ? ['acceptance'] : []),
        ],
      }
    : REVIEW_SCHEMA;
}

export interface LookAtPlace {
  file: string;
  lines?: string;
  why: string;
}

export interface ReviewOutput {
  verdict: 'approve' | 'revise' | 'reselect' | 'escalate';
  findings_markdown: string;
  human_review?: 'not_needed' | 'needed';
  human_review_reason?: string;
  look_at?: LookAtPlace[];
  /** 変更のまとまり。エージェントの文なので、読むときは parseReviewGroups を通す */
  review_groups?: unknown;
  /** 受け入れ基準ごとの判定（承認済みの仕様があるときだけ）。エージェントの文なので、読むときは parseAcceptance を通す */
  acceptance?: unknown;
}

const isLookAtPlace = (p: unknown): p is LookAtPlace => {
  const o = p as LookAtPlace | undefined;
  return Boolean(
    o &&
    isText(o.file) &&
    isText(o.why) &&
    (o.lines === undefined || typeof o.lines === 'string'),
  );
};

/**
 * ⑤ レビューで承認するときは、人が見るべきかの 3 項目が要る（外から来るデータなので、境界で確かめる）。
 * 承認しない判定は、実装に戻るだけなので、この項目を求めない
 */
export function isReviewOutput(
  v: unknown,
  gate: ReviewGate = 'selection',
): v is ReviewOutput {
  const o = v as ReviewOutput;
  const base = Boolean(
    o &&
    typeof o.findings_markdown === 'string' &&
    (gate === 'spec'
      ? ['approve', 'revise', 'escalate']
      : ['approve', 'revise', 'reselect', 'escalate']
    ).includes(o.verdict),
  );
  if (!base || gate !== 'review' || o.verdict !== 'approve') return base;
  return (
    (o.human_review === 'needed' || o.human_review === 'not_needed') &&
    isText(o.human_review_reason) &&
    Array.isArray(o.look_at) &&
    o.look_at.every(isLookAtPlace) &&
    (o.human_review === 'not_needed' || o.look_at.length > 0)
  );
}

// ---- Issue に書くコメント ----

export const FOOTER =
  '\n\n<sub>🤖 このコメントは分身（twin）が書きました</sub>';

const GOAL_HEADING = '#### ゴール';
const CHANGE_HEADING = '#### 最小の変更（やらないことを含む）';
const RESULT_HEADING = '#### 成果';

/** Issue のコメントから ① のゴールと最小の変更を読み戻す。見出しは stageComment が書く形に合わせる */
export function parseScope(body: string): Scope | undefined {
  const g = body.indexOf(`\n${GOAL_HEADING}\n`);
  const c = body.indexOf(`\n${CHANGE_HEADING}\n`);
  const r = body.indexOf(`\n${RESULT_HEADING}\n`);
  if (g < 0 || c < g || r < c) return undefined;
  const goal = body.slice(g + GOAL_HEADING.length + 2, c).trim();
  const smallest = body.slice(c + CHANGE_HEADING.length + 2, r).trim();
  return goal && smallest ? { goal, smallest_change: smallest } : undefined;
}

/** AI が成果の文に署名まで書くことがある。署名は本体が 1 回だけ付ける */
const withoutSignature = (text: string): string =>
  text
    .replace(/\s*<sub>[^<]*分身（twin）が書きました[^<]*<\/sub>\s*/g, '\n')
    .trim();

/**
 * 分身の本体が書く記録（許可した操作、許可を求めた依頼、上限）。定型の文だが、依頼の呼び名や拒否の理由に、
 * エージェントの入力から取った文字が入りうるので、行ごとに無害化する（行の並びと空行は変えない）
 */
const recordNote = (note: string, repo?: string): string =>
  note
    .split('\n')
    .map((l) => (l.trim() ? sanitizeLine(l, { repo, max: 600 }) : l))
    .join('\n');

export function stageComment(
  stage: Stage,
  out: StageOutput,
  run: string,
  /** 分身の本体が書く記録（許可した操作を使ったか）。分身の文章とは別に、末尾に足す */
  note = '',
  /** この repo の github.com へのリンクだけ、リンクのまま残す（公開の場に書く分身の文章の無害化） */
  repo?: string,
  /** 本体が描く表。仕様の段階は仕様（受け入れ基準とタスク）、結果共有は最新の ⑤ の照合の表。モデルに書き写させない */
  attach?: { spec?: Spec; collation?: string },
): string {
  const prose = (t: string) => sanitizeProse(t, { repo });
  const scope =
    isText(out.goal) && isText(out.smallest_change)
      ? `${GOAL_HEADING}\n${prose(out.goal)}\n\n${CHANGE_HEADING}\n${prose(out.smallest_change)}\n\n${RESULT_HEADING}\n`
      : '';
  const tables = [
    attach?.spec ? specSections(attach.spec) : '',
    attach?.collation ?? '',
  ].filter(Boolean);
  const detail = attach?.spec ? `\n${specDetail(attach.spec)}` : '';
  return `${marker('stage', { stage, run, outcome: out.outcome })}${detail}
### ${STAGE_LABEL[stage]}

${scope}${prose(withoutSignature(out.summary_markdown))}${out.pr_url ? `\n\nPR: ${sanitizeLine(out.pr_url, { repo })}` : ''}${tables.map((t) => `\n\n${t}`).join('')}${recordNote(note, repo)}${FOOTER}`;
}

/**
 * 振り分けの結果。ゴールと最小の変更は ① と同じ見出しで書くので、① が無い手順でも parseScope が読み戻せる
 */
export function triageComment(
  out: TriageOutput,
  skipped: Stage[],
  repo?: string,
  kinds: readonly KindDef[] = DEFAULT_KINDS,
): string {
  const prose = (t: string) => sanitizeProse(t, { repo });
  const skips = skipped.length
    ? `\n${skipped.map((s) => STAGE_LABEL[s]).join('と')}は省きます。`
    : '';
  return `${marker('triage', { kind: out.kind })}
### 振り分け: ${kindName(kinds, out.kind)}

${GOAL_HEADING}
${prose(out.goal)}

${CHANGE_HEADING}
${prose(out.smallest_change)}

${RESULT_HEADING}
${prose(out.reason)}${skips}${FOOTER}`;
}

/** 手順を変えたとき（広げたとき）の 1 行 */
export function routeComment(
  from: TicketKind | undefined,
  to: TicketKind,
  stage: Stage,
  kinds: readonly KindDef[] = DEFAULT_KINDS,
): string {
  return `${marker('route', { kind: to })}
${STAGE_LABEL[stage]}が要るので、種類を「${from === undefined ? (kinds[0]?.name ?? '未判定') : kindName(kinds, from)}」から「${kindName(kinds, to)}」に広げました。${FOOTER}`;
}

export function decisionComment(
  id: string,
  stage: Stage,
  d: NonNullable<StageOutput['decision']>,
  repo?: string,
): string {
  const line = (t: string) => sanitizeLine(t, { repo });
  const alts =
    d.alternatives
      .map((a) => `${line(a.option)}（${line(a.why_not)}）`)
      .join('、') || 'なし';
  return `${marker('decision', { id, stage, confidence: d.confidence })}
### 判断: ${line(d.chosen)}
- 理由: ${line(d.rationale)}
- 他の候補: ${alts}
- 確信度: ${d.confidence}

👍 / 👎 や返信でフィードバックをください。${FOOTER}`;
}

export function reviewComment(
  gate: ReviewGate,
  r: ReviewOutput,
  round: number,
  /** 承認の対象にしたコミット。あとで増えたら、承認は無効（マージの前に確かめる） */
  head?: string,
  repo?: string,
  /** ⑤ のとき、受け入れ基準ごとの照合の表（本体が描く） */
  collation?: string,
): string {
  const prose = (t: string) => sanitizeProse(t, { repo });
  const label = {
    approve: '承認',
    revise: '要修正',
    reselect: '選び直し',
    escalate: '本人に確認',
  }[r.verdict];
  const needed = r.human_review === 'needed';
  const places = (r.look_at ?? [])
    .map(
      (p) =>
        `- \`${sanitizeLine(`${p.file}${p.lines ? `:${p.lines}` : ''}`, { repo, max: 200 }).replace(/`/g, "'")}\`: ${sanitizeLine(p.why, { repo })}`,
    )
    .join('\n');
  // 分身が読み戻す正本は印の隣の 1 行（URL エンコードして、--> などで切れないようにする）。下の節は人が読む用
  const detail = r.human_review
    ? `\n<!-- twin:review-detail ${encodeURIComponent(JSON.stringify({ reason: r.human_review_reason ?? '', look_at: r.look_at ?? [] }))} -->`
    : '';
  const human = r.human_review
    ? `\n\n#### 人が見るべきか\n${needed ? '要' : '不要'}: ${sanitizeLine(r.human_review_reason ?? '', { repo })}${places ? `\n${places}` : ''}`
    : '';
  return `${marker('review', { gate, verdict: r.verdict, round, head, human_review: r.human_review })}${detail}
### AI レビュー（${GATE_LABEL[gate]}）: ${label}

${prose(r.findings_markdown)}${collation ? `\n\n${collation}` : ''}${human}${FOOTER}`;
}

/** reviewComment が書いた、人が見るべきかの理由と場所を読み戻す */
export function parseReviewDetail(
  body: string,
): { reason: string; look_at: LookAtPlace[] } | undefined {
  const m = /^<!-- twin:review-detail (\S+) -->$/m.exec(body);
  if (!m) return undefined;
  try {
    const d = JSON.parse(decodeURIComponent(m[1] as string)) as {
      reason?: unknown;
      look_at?: unknown;
    };
    return {
      reason: typeof d.reason === 'string' ? d.reason : '',
      look_at: Array.isArray(d.look_at) ? d.look_at.filter(isLookAtPlace) : [],
    };
  } catch {
    return undefined;
  }
}

/**
 * 折りたたみの中身は他人が決められる文字列（コマンドなど）。
 * </details> や <!-- でアプリの読み戻し（コメントや details の除去）を途中で切らせず、フェンスも閉じさせない
 */
function detailsBlock(d: { summary: string; body: string }): string {
  // 見えない文字・向きを変える文字は、読む人から隠れないよう \u{XXXX} にして書く
  const safe = escapeForDisplay(d.body)
    .replace(/<(\/?)details/gi, '<\\$1details')
    .replace(/<!--/g, '<\\!--');
  const longest = Math.max(
    0,
    ...(safe.match(/~+/g) ?? []).map((m) => m.length),
  );
  const fence = '~'.repeat(Math.max(4, longest + 1));
  return `\n<details><summary>${d.summary}</summary>\n\n${fence}\n${safe}\n${fence}\n\n</details>\n`;
}

/** 相談の前の検討の要約。アプリが読み戻す（shared/escalation.ts の PERSPECTIVE）ので、形を変えるときは両方を直す */
const perspectives = (e: Escalation): string =>
  e.perspectives?.length
    ? `\n#### 事前の検討\n${e.perspectives.map((p) => `- ${oneLine(p.role)}: ${oneLine(p.summary)}`).join('\n')}\n`
    : '';

/** 止めた操作ごとの説明。アプリが読み戻す（shared/escalation.ts の EXPLAIN_*）ので、形を変えるときは両方を直す */
function explanations(e: Escalation): string {
  if (!e.explanations?.length) return '';
  const rows = e.explanations.map((x) =>
    x.note !== undefined
      ? `- ${oneLine(x.action)}\n  - 分身の文: ${oneLine(x.note)}`
      : `- ${oneLine(x.action)}\n  - したかったこと: ${oneLine(x.purpose)}${x.instead?.trim() ? `\n  - 代わりにしたこと: ${oneLine(x.instead)}` : ''}${x.without?.trim() ? `\n  - 操作なしで進めると: ${oneLine(x.without)}` : ''}`,
  );
  // 目的と理由は分身が書いた文。プログラムが確かめたものではないと、読む人に伝える
  const caveat = e.explanations.some((x) => x.note === undefined)
    ? `\n_${EXPLAIN_CAVEAT}_`
    : '';
  return `\n#### 分身の説明\n${rows.join('\n')}${caveat}\n`;
}

const oneLine = (t: string) => t.replace(/\s*\n\s*/g, ' ').trim();

/** 見出しは 1 行、30 文字まで。長いときは切る。「**」は見出しの目印と紛れるので除く */
const clipHeadline = (t: string) => {
  const chars = [...oneLine(t).replace(/\*/g, '')];
  return chars.length > HEADLINE_MAX
    ? `${chars.slice(0, HEADLINE_MAX - 1).join('')}…`
    : chars.join('');
};

/**
 * 本人への確認。アプリが見出しと「N. 選択肢（推奨）」の行を読み戻す（renderer/escalation-view.ts）ので、形を変えるときは両方を直す。
 * details は生のコマンドなど、読まなくても答えられるが後で確かめたいもの。折りたたんで末尾に置く
 */
export function escalationComment(
  id: string,
  reason: string,
  e: Escalation,
  details?: { summary: string; body: string },
  /** 印に足す値（マージの確認が見せたコミットなど） */
  attrs?: Record<string, string>,
): string {
  const opts = e.options
    .map(
      (o, idx) =>
        `${idx + 1}. ${oneLine(o.label)}${e.recommended === idx + 1 ? (e.recommended_by === 'twin' ? '（分身のおすすめ）' : '（推奨）') : ''}${o.consequence.trim() ? `\n   - 選ぶと: ${oneLine(o.consequence)}` : ''}${o.needs_input && o.input_hint?.trim() ? `\n   - 入力が必要: ${oneLine(o.input_hint)}` : ''}`,
    )
    .join('\n');
  const links = e.look_at
    .map(
      (l) =>
        // 見てほしいもの（sanitizeEscalation を通ったもの）。ラベルの括弧は、削らずに \ で打ち消す（削ると `[:]` が崩れる）。
        // URL の & は文字参照に使えないよう &amp; にする（`&#46;` で `.` を作れない）
        `- [${l.title.replace(/[[\]]/g, '\\$&')}](${l.url.replace(/&/g, '&amp;')})`,
    )
    .join('\n');
  return `${marker('escalation', { id, reason, ...attrs })}
### 判断をお願いします

**${clipHeadline(e.headline)}**

${e.background.trim() ? `#### 背景\n${e.background.trim()}\n\n` : ''}${e.question.trim() ? `#### 質問\n${e.question.trim()}\n` : ''}${explanations(e)}
#### 選択肢
${opts}
${e.recommended_reason?.trim() ? `\n#### 推奨の理由\n${e.recommended_reason.trim()}\n` : ''}${perspectives(e)}${links ? `\n#### 見てほしいもの\n${links}\n` : ''}${details ? detailsBlock(details) : ''}
アプリで答えると、続きから進みます。${FOOTER}`;
}
