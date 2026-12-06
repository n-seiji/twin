import type { Autonomy, Stage, Ticket, TicketComment } from '../shared/types';
import { marker } from './domain';

/**
 * 各ステージの進め方（仕様書 6.3、9 章）と、エージェントの出力の形。
 * エージェントは Issue に直接書かない。最後の JSON を分身の本体が Issue に書く。
 */

export const STAGE_TITLE: Record<Stage, string> = {
  problem: '① 課題の深掘り',
  solutions: '② 解決策の検討',
  selection: '③ 選択',
  implementation: '④ 実装',
  review: '⑤ レビュー',
  report: '⑥ 結果共有',
  done: '完了',
};

const STAGE_GUIDE: Record<Exclude<Stage, 'done'>, string> = {
  problem: `表面の要望から「本当の課題」を見つける。
- まず「ほんとにいまやる？」を考える。やらない・後回しが最善なら outcome を "wontdo" にする（本人に確認する）
- 誰がどんな場面で使うのかを想定し、どこで困っているのかを考える
- 解けたら「誰のどんな行動がどう変わるか」と、それをどう確かめるか（測り方）を書く。書けないなら作らない方向で考える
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
- 確信が持てない（confidence: low）なら outcome を "escalate" にして本人に聞く
- 好みで決まる分岐は自分で決めてよい`,
  implementation: `③ で選んだ解を実装する。
- 作業はワークスペース（このディレクトリ）の中だけで行う。ブランチは既に切ってある
- テストを書いて通す。動くものは実際に動かして確かめる
- 意味のある単位でコミットし、このブランチを origin に push する。{{PR}}ベースブランチへの push はしない
- テストや確認の基準を、通すために変えない
- 前提が崩れたら outcome を "back"（back_to: "solutions"）にする
- 成果: 作業ブランチ、PR、主な変更、試作との差分、詰まった点`,
  review: `実装を確かめる。
- テストを実行し、実際に動かして（Web なら Playwright などで触って）動作を確かめる
- 直すべき点があれば直してコミット・push してよい。テストや確認の基準を、通すために変えない
- 成果: 実行したコマンドとその結果（証拠）、動作確認の結果、気になった点。このあと独立した AI レビュアーが判定する`,
  report: `結果を本人に共有する。
- 何をしたか、課題がどう解けたか、動作の見方（ブランチ、PR、起動方法）、残った課題を、短く分かりやすく書く`,
};

const PR_RULE: Record<Autonomy, string> = {
  assist:
    'PR はまだ出さない（任せ方が assist なので、PR は本人が確認してから）。',
  supervised:
    'PR が無ければ draft の PR を作る（gh pr create --draft）。マージはしない。',
  dark: 'PR が無ければ PR を作る（gh pr create）。マージは ⑤ のレビューで承認されてから。',
};

export function systemAppend(profile: string): string {
  return `
# あなたは「分身（twin）」
本人の代わりにプロジェクトを前に進める。GitHub Issue 1 件をチケットとし、課題 → 解決策 → 選択 → 実装 → レビュー → 結果共有の順に進める。
- 本人に聞くのは AI では判断できないときだけ。それ以外は自分で決めて進める
- Issue にはあなたが直接書かない（gh issue comment などは止められる）。最後の JSON の内容を分身の本体が Issue に書く
- ベースブランチへのマージ、デプロイ、課金、データの削除、外部への送信は止められる。必要なら outcome を "escalate" にして理由を書く
- 書くものは日本語で、本人が後から読んで分かるように

# 本人の判断基準（profile）
${profile.trim() || '（未記入）'}
`;
}

function formatComments(comments: TicketComment[], limit = 30): string {
  return comments
    .slice(-limit)
    .map(
      (c) =>
        `--- ${c.byTwin ? '分身' : `@${c.author}`}（${c.createdAt}）${c.marker ? ` [${c.marker.kind}]` : ''}\n${c.body.trim()}`,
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
}

export function stagePrompt(i: StagePromptInput): string {
  return `# チケット ${i.ticket.id}: ${i.ticket.title}
${i.ticket.url}

## Issue の本文
${i.ticket.body.trim() || '（本文なし）'}

## これまでの経緯（Issue のコメント）
${formatComments(i.comments) || '（まだない）'}

## 今のステージ: ${STAGE_TITLE[i.stage]}
${STAGE_GUIDE[i.stage].replace('{{PR}}', PR_RULE[i.autonomy])}

## 作業場所
- ワークスペース: ${i.workspace}
- 作業ブランチ: ${i.branch}（ベース: ${i.baseBranch}）
${i.repoInstructions ? `\n## このリポジトリの指示（WORKFLOW.md）\n${i.repoInstructions}\n` : ''}${
    i.notes.length
      ? `\n## 今回特に踏まえること\n${i.notes.map((n) => `- ${n}`).join('\n')}\n`
      : ''
  }
## 最後に
ステージの成果を JSON で返す。summary_markdown はそのまま Issue のコメントになる。`;
}

export const STAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary_markdown', 'outcome'],
  properties: {
    summary_markdown: {
      type: 'string',
      description: 'このステージの成果。Issue にそのまま書く Markdown',
    },
    outcome: {
      type: 'string',
      enum: ['advance', 'back', 'escalate', 'wontdo'],
      description:
        'advance: 次のステージへ / back: 前のステージへ戻る / escalate: 本人に聞く / wontdo: やらないと結論（本人に確認する）',
    },
    back_to: {
      type: 'string',
      enum: ['problem', 'solutions', 'implementation'],
    },
    decision: {
      type: 'object',
      additionalProperties: false,
      required: ['chosen', 'rationale', 'alternatives', 'confidence'],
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
      },
    },
    escalation: {
      type: 'object',
      additionalProperties: false,
      required: ['question', 'options'],
      properties: {
        question: { type: 'string' },
        options: { type: 'array', items: { type: 'string' } },
        recommended: {
          type: 'integer',
          description: 'options の何番目（1 始まり）を勧めるか',
        },
      },
    },
    pr_url: { type: 'string' },
  },
} as const;

export interface StageOutput {
  summary_markdown: string;
  outcome: 'advance' | 'back' | 'escalate' | 'wontdo';
  back_to?: 'problem' | 'solutions' | 'implementation';
  decision?: {
    chosen: string;
    rationale: string;
    alternatives: { option: string; why_not: string }[];
    confidence: 'high' | 'medium' | 'low';
  };
  escalation?: { question: string; options: string[]; recommended?: number };
  pr_url?: string;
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

export function reviewerPrompt(i: {
  ticket: Ticket;
  gate: 'selection' | 'review';
  comments: TicketComment[];
  workspace: string;
  baseBranch: string;
}): string {
  const what =
    i.gate === 'selection'
      ? `③ 選択の判定。本当の課題、解決策の候補と比較、選んだ解が妥当かを見る。
- approve: この解で実装に進んでよい
- revise: 候補の検討が足りない・選び方がおかしい（② に戻す）
- escalate: AI では決められない（本人に聞く）`
      : `⑤ レビューの判定。差分（git diff origin/${i.baseBranch}...HEAD）、テスト、動作確認の結果を見る。
- テストは自分でも実行して確かめる。実行した証拠（コマンドと結果）が Issue に無く、自分でも確かめられなければ「未検証」と明記する
- テストや確認の基準を、通すために変えていないかを見る（変えていれば revise）
- approve: 結果共有に進んでよい
- revise: 実装を直す必要がある（④ に戻す）
- reselect: そもそも選んだ解が違う（② に戻す）
- escalate: AI では決められない（本人に聞く）`;
  return `あなたは独立した AI レビュアー。実装役の考えは知らされていない。Issue に書かれた成果とリポジトリの中身だけで判定する。
ファイルは書き換えられない。

# チケット ${i.ticket.id}: ${i.ticket.title}
## Issue の本文
${i.ticket.body.trim() || '（本文なし）'}

## これまでの経緯
${formatComments(i.comments)}

## 判定すること
${what}

ワークスペース: ${i.workspace}
指摘は具体的に（どこが、なぜ、どうすればよいか）。`;
}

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
  },
} as const;

export interface ReviewOutput {
  verdict: 'approve' | 'revise' | 'reselect' | 'escalate';
  findings_markdown: string;
}

export function isReviewOutput(v: unknown): v is ReviewOutput {
  const o = v as ReviewOutput;
  return Boolean(
    o &&
    typeof o.findings_markdown === 'string' &&
    ['approve', 'revise', 'reselect', 'escalate'].includes(o.verdict),
  );
}

// ---- Issue に書くコメント ----

const FOOTER = '\n\n<sub>🤖 このコメントは分身（twin）が書きました</sub>';

export function stageComment(
  stage: Stage,
  out: StageOutput,
  run: string,
): string {
  return `${marker('stage', { stage, run, outcome: out.outcome })}
### ${STAGE_TITLE[stage]}

${out.summary_markdown.trim()}${out.pr_url ? `\n\nPR: ${out.pr_url}` : ''}${FOOTER}`;
}

export function decisionComment(
  id: string,
  stage: Stage,
  d: NonNullable<StageOutput['decision']>,
): string {
  const alts =
    d.alternatives.map((a) => `${a.option}（${a.why_not}）`).join('、') ||
    'なし';
  return `${marker('decision', { id, stage, confidence: d.confidence })}
### 判断: ${d.chosen}
- 理由: ${d.rationale}
- 他の候補: ${alts}
- 確信度: ${d.confidence}

👍 / 👎 や返信でフィードバックをください。${FOOTER}`;
}

export function reviewComment(
  gate: 'selection' | 'review',
  r: ReviewOutput,
  round: number,
): string {
  const label = {
    approve: '承認',
    revise: '要修正',
    reselect: '選び直し',
    escalate: '本人に確認',
  }[r.verdict];
  return `${marker('review', { gate, verdict: r.verdict, round })}
### AI レビュー（${gate === 'selection' ? '③ 選択' : '⑤ 実装'}）: ${label}

${r.findings_markdown.trim()}${FOOTER}`;
}

export function escalationComment(
  id: string,
  reason: string,
  e: { question: string; options: string[]; recommended?: number },
  summary?: string,
): string {
  const opts = e.options
    .map(
      (o, idx) =>
        `${idx + 1}. ${o}${e.recommended === idx + 1 ? '（推奨）' : ''}`,
    )
    .join('\n');
  return `${marker('escalation', { id, reason })}
### 判断をお願いします
${summary ? `${summary.trim()}\n\n` : ''}${e.question.trim()}

${opts}

返信で番号か方針を書いてください。返信したら、分身をもう一度実行すると続きから進めます。${FOOTER}`;
}
