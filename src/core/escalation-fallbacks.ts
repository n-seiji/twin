import type { Stage } from '../shared/types';
import type { BlockedOperation, EscalationKind } from './guard';
import { STAGE_TITLE, type Escalation, type StageOutput } from './prompts';

/**
 * AI が escalation を書かなかった（または形が崩れていた）ときに、オーケストレーターが知っていることから組み立てる確認。
 * 本人はこのコメントだけ読んで答える前提なので、生のコマンドは本文に出さない。
 */

const KIND_LABEL: Record<EscalationKind, string> = {
  open_pr: 'PR の作成',
  merge_to_base: 'ベースブランチへのマージ・push',
  deploy: 'デプロイ・公開',
  payment: '課金が発生する操作',
  data_deletion: 'データの削除',
  external_send: '外部への送信（メール、チャット、外部 API への書き込みなど）',
};

const INSTRUCT: Escalation['options'][number] = {
  label: '方針を指示する（返信に書く）',
  consequence: '返信に書いた方針で、分身が同じステージをやり直します。',
};

const clip = (t: string, n = 600) =>
  t.trim().length > n ? `${t.trim().slice(0, n)}…` : t.trim();
const prLink = (out: StageOutput): Escalation['look_at'] =>
  out.pr_url ? [{ title: 'PR', url: out.pr_url }] : [];

/** 止めた操作の、本文に出さない詳細（折りたたんで末尾に置く） */
export const blockedDetails = (b: BlockedOperation) => ({
  summary: '止めた操作の詳細（コマンド）',
  body: b.command,
});

export function blockedEscalation(
  stage: Stage,
  b: BlockedOperation,
  out: StageOutput,
): Escalation {
  return {
    background: `${STAGE_TITLE[stage]}の作業中に、「${KIND_LABEL[b.kind]}」にあたる操作が必要になり、分身が実行を止めました。止めた理由: ${b.reason}。分身からこの操作が必要な理由の説明は返っていないので、直前の${STAGE_TITLE[stage]}のコメントと、末尾の「止めた操作の詳細」を見て判断してください。`,
    question: `「${KIND_LABEL[b.kind]}」を実行してよいですか？`,
    options: [
      {
        label: '実行してよい（本人が実行する）',
        consequence:
          '分身は実行しません。あなたが実行したあと、分身をもう一度実行すると、済んだものとして続きから進めます。',
      },
      {
        label: '実行しないで進める',
        consequence: 'この操作なしで、できる範囲で作業を続けます。',
      },
      INSTRUCT,
    ],
    look_at: prLink(out),
  };
}

/** 確信が持てない判断、または理由の説明なしに本人へ回された判断 */
export function uncertainEscalation(
  stage: Stage,
  out: StageOutput,
): Escalation {
  const d = out.decision;
  if (!d) {
    return {
      background: `${STAGE_TITLE[stage]}の作業で、分身が本人の判断を求めて止まりましたが、理由の説明は返っていません。直前のコメントの内容: ${clip(out.summary_markdown)}`,
      question: 'どの方針で進めますか？',
      options: [
        {
          label: 'このまま進める',
          consequence: '直前のコメントの内容で、次のステージに進みます。',
        },
        INSTRUCT,
      ],
      look_at: prLink(out),
    };
  }
  const alts =
    d.alternatives
      .map((a) => `${a.option}（見送った理由: ${a.why_not}）`)
      .join('、') || 'なし';
  return {
    background: `${STAGE_TITLE[stage]}で「${d.chosen}」を選びましたが、確信度が低いため止めました。選んだ理由: ${d.rationale}。他の候補: ${alts}。`,
    question: 'どの案で進めますか？',
    options: [
      {
        label: d.chosen,
        consequence: `分身が選んだ案のまま、${STAGE_TITLE[stage]}を進めます。`,
      },
      ...d.alternatives.map((a) => ({
        label: a.option,
        consequence: `この案に切り替えて、${STAGE_TITLE[stage]}をやり直します。`,
      })),
      INSTRUCT,
    ],
    recommended: 1,
    recommended_reason: `分身が選んだ案です。理由: ${d.rationale}`,
    look_at: prLink(out),
  };
}

export function wontdoEscalation(stage: Stage, out: StageOutput): Escalation {
  return {
    background: `${STAGE_TITLE[stage]}の検討で、分身は「いまはやらない」が最善と判断しました。直前のコメントの内容: ${clip(out.summary_markdown)}`,
    question: '「やらない」という結論でよいですか？',
    options: [
      {
        label: 'やらない（Issue は本人が閉じる）',
        consequence: '分身はこれ以上進めません。Issue を閉じるのはあなたです。',
      },
      {
        label: 'やる。課題を見直して進める',
        consequence: '返信を踏まえて、分身が同じステージをやり直します。',
      },
      INSTRUCT,
    ],
    recommended: 1,
    recommended_reason: '分身の結論です。',
    look_at: prLink(out),
  };
}

export function maxTurnsEscalation(stage: Stage, turns: number): Escalation {
  return {
    background: `${STAGE_TITLE[stage]}の作業が、決められたターン数（${turns} ターン）を使っても終わりませんでした。途中の内容は Issue に出ていません。`,
    question: 'どう進めますか？',
    options: [
      {
        label: '上限を上げて続ける',
        consequence:
          '設定のターン数の上限を上げてから、もう一度実行します。費用はその分増えます。',
      },
      {
        label: 'ここまでの内容で次に進める',
        consequence:
          '作業ブランチにあるものを前提に、返信を踏まえて同じステージを続けます。',
      },
      INSTRUCT,
    ],
    look_at: [],
  };
}

/** findings: 直近の AI レビューのコメント本文（印と署名は外して渡す） */
export function disagreementEscalation(
  stage: Stage,
  rounds: number,
  findings: string,
): Escalation {
  return {
    background: `${STAGE_TITLE[stage]}の AI レビューが ${rounds} 回続けて承認にならず、やり取りの上限に達しました。直近のレビューの内容: ${clip(findings) || '（取得できませんでした）'}`,
    question: 'どう進めますか？',
    options: [
      {
        label: '実装役の案で進める',
        consequence: 'レビュアーの指摘は採用せず、いまの内容のまま進めます。',
      },
      {
        label: 'レビュアーの指摘に従う',
        consequence: '指摘の通りに直してから進めます。',
      },
      INSTRUCT,
    ],
    look_at: [],
  };
}

export function reviewerEscalation(stage: Stage, findings: string): Escalation {
  return {
    background: `${STAGE_TITLE[stage]}の AI レビュアーが、AI だけでは決められないと判断しました。レビュアーの指摘: ${clip(findings)}`,
    question: 'どう進めますか？',
    options: [
      {
        label: 'このまま進める',
        consequence:
          '指摘を踏まえたうえで、いまの内容のまま次のステージに進みます。',
      },
      INSTRUCT,
    ],
    look_at: [],
  };
}
