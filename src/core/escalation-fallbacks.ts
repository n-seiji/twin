import { KIND_WORDS, describeBlocked } from '../shared/blocked';
import { parseSelfContained } from './self-contained';
import { PERMIT_OPTION_TEXT } from '../shared/permit';
import { MAX_TURNS_RERUN_LABEL } from '../shared/reply-policy';
import { escapeHiddenChars } from '../shared/printable';
import { DEFAULT_KINDS, kindName, type KindDef } from '../shared/definitions';
import { STAGE_LABEL, type Stage, type TicketKind } from '../shared/types';
import { agentText, type BlockedItem } from './blocked-decision';
import type { BlockedOperation } from './guard';
import { operationLines, summarizeOperation } from './operation-summary';
import type { RefusedRequest } from './permission-requests';
import type { Escalation, StageOutput } from './prompts';

/**
 * AI が escalation を書かなかった（または形が崩れていた）ときに、オーケストレーターが知っていることから組み立てる確認。
 * 本人はこのコメントだけ読んで答える前提なので、生のコマンドは本文に出さない。
 * ステージ名は画面のステージバーと同じ呼び名を使う（円数字は画面に出ない）。
 * どの確認も、勧める案とその理由、または勧めない理由を recommended_reason に持つ。
 */

const name = (stage: Stage) => STAGE_LABEL[stage];

// 選択肢の文面に「（推奨）」を書かない。recommended を付ければ、escalationComment が 1 つだけ足す
// （文面に書くと二重になり、アプリの読み戻しが 1 つしか外さないので、文面が表（shared/reply-policy.ts）と合わなくなる）

/** 選択肢の文面。選んだ選択肢でプログラムが動くものは、orchestrator.ts が同じ定数で読む（文面だけ変えると、読み戻しが外れる） */
export const REVIEW_GAP_REPORT_LABEL = '変更を捨てて調査として報告する';
export const WIDEN_LABEL = '機能として進める';
export const REPORT_ONLY_LABEL = '報告だけで終える';
export const SPEC_APPROVE_LABEL = '承認する';
export const SPEC_REVISE_LABEL = '直してほしい';
export const SPEC_STOP_LABEL = 'やめる';

const INSTRUCT: Escalation['options'][number] = {
  label: '方針を指示する（返信に書く）',
  consequence: '返信に書いた方針で、分身が同じ段階をやり直します。',
};

const clip = (t: string, n = 600) =>
  t.trim().length > n ? `${t.trim().slice(0, n)}…` : t.trim();
const prLink = (out: StageOutput): Escalation['look_at'] =>
  out.pr_url ? [{ title: 'PR', url: out.pr_url }] : [];

/**
 * 止めた操作の 1 文の説明。表示用の 1 行（200 文字で切ってある）ではなく、入力の全文から作る（切れ目で宛先が変わって見えないように）。
 * 許可の対象にできる操作は、受け入れた URL のホストだけを宛先にする
 */
export function describeOp(op: BlockedOperation): string {
  const cmd = op.tool === 'Bash' ? op.input?.command : undefined;
  if (typeof cmd !== 'string')
    return describeBlocked(op.command, op.kind, undefined, op.requested);
  const parsed = op.grantable ? parseSelfContained(cmd) : undefined;
  return describeBlocked(
    `Bash ${cmd}`,
    op.kind,
    parsed?.ok ? parsed.url : undefined,
    op.requested,
  );
}

/**
 * 止めた操作の、本文に出さない詳細（折りたたんで末尾に置く）。見出しは説明の文（複数ならつなぐ）。
 * 中身は、操作ごとの道具・宛先・入力の長さと SHA-256 だけで、コマンドの文字は書かない（公開コメントなので。
 * 全文は、core の記録を持つこの Mac のアプリが出す）
 */
export const blockedDetails = (ops: BlockedOperation[]) => ({
  summary: ops.map(describeOp).join('。'),
  body: operationLines(ops),
});

/**
 * 勧める案とその理由。分身の報告が勧めてよいのは「この操作なしで続ける」だけ。許可（選択肢 1）は、どんな報告があっても勧めない。
 * 「自分で実行してから続ける」は、分身の言い分では勧めない（攻撃された分身が本人に実行させる流れを作れてしまう）。
 * 分身の報告に基づく推奨には recommended_by: 'twin' を付け、画面で「分身のおすすめ」と出す。
 * 報告が無いときは、ステージの出力から分かることだけで決める（こちらはプログラムのおすすめ）
 */
function blockedRecommendation(
  stage: Stage,
  items: BlockedItem[],
  finished: boolean,
  /** 「この操作なしで続ける」の選択肢の番号。許可の選択肢があるときは 2、ないときは 1 */
  without: number,
): Pick<Escalation, 'recommended' | 'recommended_by' | 'recommended_reason'> {
  const fallback = finished
    ? {
        recommended: without,
        recommended_reason: `${name(stage)}の作業はこの操作を除いて終わっているので、操作なしで続けても支障がないと見ています。`,
      }
    : {};
  const reports = items.map((i) => i.report);
  if (reports.some((r) => !r)) return fallback;
  const rs = reports as NonNullable<(typeof reports)[number]>[];
  const why = rs
    .filter((r) => r.needed)
    .map((r) => r.without)
    .filter(Boolean)
    .join(' ');
  if (rs.every((r) => !r.needed || r.recommend === 'without'))
    return {
      recommended: without,
      recommended_by: 'twin',
      recommended_reason: rs.some((r) => r.needed)
        ? `分身の見立てです。${why}`.trim()
        : '分身の見立てです。分身は、この操作はもう要らないと報告しています。ただし、止めた操作は分身が何と報告しても、本人に確認する決まりです。',
    };
  // 勧める案が無いときは、理由も書かない（「勧めない理由」は、本人が決める助けにならない）
  return {};
}

/**
 * ガードが止めた操作のうち、本人に聞くもの。分身の説明（したかったこと・代わりにしたこと）があれば、先頭に出す。
 * permit: 許可できる操作だけのとき（core が止めた操作の記録を残してあるとき）、選択肢の 1 を「許可する」にする。
 * 許可におすすめは付けない（分身の報告が勧められるのは「この操作なしで続ける」だけ）。
 * 止めた操作があるときの確認は、分身が自分で確認（escalation）を書いていても、必ずこの関数で組む。
 * 分身の確認の選択肢は、許可に見えても許可を作らない（選んでも分身はまた止まる）ので使わず、文章だけを「分身の説明」として添える。
 * grantableAlone: 単独なら許可できる操作の番号（1 始まり）。許可できないものが混ざって許可を出さないときに、本人に理由を伝える
 */
export function blockedEscalation(
  stage: Stage,
  items: BlockedItem[],
  out: StageOutput,
  permit = false,
  opts: {
    written?: Escalation;
    grantableAlone?: number[];
    /** 分身が頼んだが、決まりで実行できない操作（許可は出さず、本人に伝える） */
    refused?: RefusedRequest[];
  } = {},
): Escalation {
  const finished = out.outcome === 'advance';
  const sentences = items.map((i) => describeOp(i.op));
  // 分身が試す前に聞いている操作と、試して止められた操作は、言い分けて伝える
  const asked = sentences.filter((_, i) => items[i]!.op.requested);
  const denied = sentences.filter((_, i) => !items[i]!.op.requested);
  const allRequested = items.length > 0 && denied.length === 0;
  const refused = opts.refused ?? [];
  const withoutOption: Escalation['options'][number] = {
    label: permit ? 'この操作なしで続ける' : 'この操作なしで続けさせる',
    consequence: '分身はこの操作をせずに続きから進めます。',
  };
  const writeOption: Escalation['options'][number] = {
    label: '方針を書いて指示する',
    consequence: '下の欄に書いた方針で、分身が同じ段階をやり直します。',
  };
  const permitOption: Escalation['options'][number] = {
    label: PERMIT_OPTION_TEXT,
    consequence: 'この 1 回だけ、上の操作をそのまま分身が実行して続けます',
  };
  const explained: NonNullable<Escalation['explanations']> = items.flatMap(
    (i, idx) =>
      i.report
        ? [
            {
              action: sentences[idx] as string,
              purpose: i.report.purpose,
              instead: i.report.instead ?? '',
              ...(i.report.needed && i.report.without
                ? { without: i.report.without }
                : {}),
            },
          ]
        : [],
  );
  for (const r of refused)
    explained.push({
      action: `分身が頼んだが、決まりで実行できない操作: ${r.label}（理由: ${r.reason}）`,
      purpose: r.purpose,
      without: r.without,
    });
  const alone = opts.grantableAlone ?? [];
  const partial =
    !permit && alone.length > 0 && alone.length < items.length
      ? `止めた操作のうち、操作 ${alone.join('・')} は単独なら許可の対象にできる形でしたが、許可は止めた操作を全部まとめて 1 回ずつ通すもので、許可できない操作が混ざるときは 1 件も通さない決まりなので、許可の選択肢は出していません。`
      : '';
  // 分身が先に許可を求めた相談では、分身の文と同じことを、依頼の目的と理由が言っている。止められた操作だけの相談で書く
  if (opts.written && denied.length > 0)
    explained.push({
      action:
        '分身が自分で書いた確認の文（参考です。この文の選択肢は使いません）',
      purpose: '',
      note: escapeHiddenChars(
        agentText(
          `${opts.written.headline}。${opts.written.background} ${opts.written.question}`,
          500,
        ),
      ),
    });
  const stopped = `${name(stage)}の作業中に、分身が${denied.join('。また、')}。止めたので、実行されていません。`;
  const kinds = [
    ...new Set(items.map((i) => KIND_WORDS[i.op.kind] ?? '操作')),
  ].join('・');
  const hosts = [
    ...new Set(items.flatMap((i, n) => summarizeOperation(i.op, n + 1).hosts)),
  ];
  return {
    headline: allRequested
      ? `${name(stage)}: ${kinds}の許可${hosts.length ? `（送り先 ${hosts.join('、')}）` : ''}`
      : permit
        ? `${name(stage)}: この操作を許可してよいか`
        : `${name(stage)}: この操作なしで続けてよいか`,
    background: `${
      allRequested
        ? ''
        : asked.length
          ? `${stopped}また、分身は試す前に確認を求めている操作もあります: ${asked.join('。また、')}（まだ実行していません）。`
          : stopped
    }${finished ? `${name(stage)}の作業は、この操作を除いて終わっています。` : ''}${partial}${refused.length ? `分身が頼んだが、決まりで実行できない操作が ${refused.length} 件あります（許可は出せません。理由は「分身の説明」に書きました）。` : ''}`,
    // 先に許可を求めた相談は、見出しが聞いていることそのもの。質問は重ねない
    question: allRequested
      ? ''
      : permit
        ? `分身が${sentences.join('。また、')}。アプリに全文を出した操作を、分身が 1 回だけ実行してよいですか？`
        : `分身が${sentences.join('。また、')}。この操作なしで続けますか、それともあなたが実行してから続けますか？`,
    options: permit
      ? [permitOption, withoutOption, writeOption]
      : [
          withoutOption,
          {
            label: '自分で実行してから続けさせる',
            consequence:
              '分身は実行しません。あなたが実行したあと、ここで答えると続きから進めます。',
          },
          writeOption,
        ],
    ...blockedRecommendation(stage, items, finished, permit ? 2 : 1),
    look_at: prLink(out),
    ...(explained.length ? { explanations: explained } : {}),
  };
}

/**
 * 分身が先に許可を求めた相談が、1 つのチケットの上限に達した。本人に伝えるのは、チケットにつきこの 1 回だけ。
 * 聞かなかった依頼は、「この操作なしで続ける」と答えれば断った扱いになり、それ以降の依頼は本人には聞かない
 */
export function requestCapEscalation(stage: Stage, cap: number): Escalation {
  return {
    headline: `${name(stage)}: 許可の確認が上限に達した`,
    background: `このチケットで、分身が実行前に許可を求めた回数が上限（${cap} 回）に達しました。聞かなかった依頼は、どれも実行されていません。これ以降の依頼は、あなたには聞きません。`,
    question: 'どう進めますか？',
    options: [
      {
        label: 'この操作なしで続ける',
        consequence:
          '聞かなかった依頼は断った扱いにして、分身は、その操作をせずに続きから進めます。',
      },
      {
        label: '方針を書いて指示する',
        consequence: '下の欄に書いた方針で、分身が同じ段階をやり直します。',
      },
    ],
    look_at: [],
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
      headline: `${name(stage)}: どの方針で進めるか`,
      background: `${name(stage)}の作業で、分身が本人の判断を求めて止まりました。直前のコメントの内容: ${clip(out.summary_markdown)}`,
      question: 'どの方針で進めますか？',
      options: [
        {
          label: 'このまま進める',
          consequence: '直前のコメントの内容で、次の段階に進みます。',
        },
        INSTRUCT,
      ],
      recommended_reason:
        '止まった理由が分からないので、勧める案はありません。直前のコメントを読んで決めてください。',
      look_at: prLink(out),
    };
  }
  const alts =
    d.alternatives
      .map((a) => `${a.option}（見送った理由: ${a.why_not}）`)
      .join('、') || 'なし';
  return {
    headline: `${name(stage)}: どの案で進めるか`,
    background: `${name(stage)}で「${d.chosen}」を選びましたが、確信度が低いため止めました。選んだ理由: ${d.rationale}。他の候補: ${alts}。`,
    question: 'どの案で進めますか？',
    options: [
      {
        label: d.chosen,
        consequence: `分身が選んだ案のまま、${name(stage)}を進めます。`,
      },
      ...d.alternatives.map((a) => ({
        label: a.option,
        consequence: `この案に切り替えて、${name(stage)}をやり直します。`,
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
    headline: `${name(stage)}: 「やらない」でよいか`,
    background: `${name(stage)}の検討で、分身は「いまはやらない」が最善と判断しました。直前のコメントの内容: ${clip(out.summary_markdown)}`,
    question: '「やらない」という結論でよいですか？',
    options: [
      {
        label: 'やらない（Issue は本人が閉じる）',
        consequence: '分身はこれ以上進めません。Issue を閉じるのはあなたです。',
      },
      {
        label: 'やる。課題を見直して進める',
        consequence: '返信を踏まえて、分身が同じ段階をやり直します。',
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
    headline: `${name(stage)}: 上限に達した。どう進めるか`,
    background: `${name(stage)}の作業が、決められたターン数（${turns} ターン）を使っても終わりませんでした。途中の内容は Issue に出ていません。`,
    question: 'どう進めますか？',
    options: [
      {
        label: MAX_TURNS_RERUN_LABEL,
        consequence:
          'ターン数の上限は変えません（変えるなら、設定で）。同じ段階をもう一度実行します。費用はその分かかります。',
      },
      {
        label: 'ここまでの内容で次に進める',
        consequence:
          '作業ブランチにあるものを前提に、返信を踏まえて同じ段階を続けます。',
      },
      INSTRUCT,
    ],
    recommended_reason:
      '費用と進み具合によって答えが変わるので、勧める案はありません。',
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
    headline: `${name(stage)}: レビューが承認しない`,
    background: `${name(stage)}の AI レビューが ${rounds} 回続けて承認にならず、やり取りの上限に達しました。直近のレビューの内容: ${clip(findings) || '（取得できませんでした）'}`,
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
    recommended_reason:
      'どちらが正しいかは変更の中身を見ないと決められないので、勧める案はありません。',
    look_at: [],
  };
}

export function reviewerEscalation(stage: Stage, findings: string): Escalation {
  return {
    headline: `${name(stage)}: AI だけでは決められない`,
    background: `${name(stage)}の AI レビュアーが、AI だけでは決められないと判断しました。レビュアーの指摘: ${clip(findings)}`,
    question: 'どう進めますか？',
    options: [
      {
        label: 'このまま進める',
        consequence:
          '指摘を踏まえたうえで、いまの内容のまま次の段階に進みます。',
      },
      INSTRUCT,
    ],
    recommended_reason:
      'AI だけでは決められない指摘なので、勧める案はありません。指摘を読んで決めてください。',
    look_at: [],
  };
}

/**
 * AI レビュアーが、仕様（受け入れ基準とタスク）に本人の確認が要ると判断した。
 * 選択肢は固定で、本人が選ぶ（orchestrator の仕様の承認が、同じ定数で読む）
 */
export function specApprovalEscalation(findings: string): Escalation {
  return {
    headline: '仕様を承認して実装に進むか',
    background: `実装に進む前に、仕様（受け入れ基準とタスク）の確認をお願いします。AI レビュアーが、本人の判断基準だけでは承認してよいと言い切れないと判断しました。レビュアーの所見: ${clip(findings) || '（取得できませんでした）'}`,
    question: 'この仕様で実装に進みますか？',
    options: [
      {
        label: SPEC_APPROVE_LABEL,
        consequence:
          'この仕様のまま実装に進みます。実装は、仕様のタスクに沿って進めます。',
      },
      {
        label: SPEC_REVISE_LABEL,
        consequence:
          '書いた指摘を踏まえて仕様を書き直し、もう一度承認を求めます。',
        needs_input: true,
        input_hint: '直してほしい点',
      },
      {
        label: SPEC_STOP_LABEL,
        consequence:
          '実装には進まず、あなたの判断待ちのまま止めます。コードは何も変わりません。',
      },
    ],
    recommended_reason:
      'AI が決められないと判断した仕様なので、勧める案はありません。受け入れ基準を読んで決めてください。',
    look_at: [],
  };
}

/** 実装のコメントがあるのに、手順にレビューが無い（種類を変えたあとなど）。レビューを飛ばして進めないために聞く */
export function reviewGapEscalation(
  kind: TicketKind | undefined,
  kinds: readonly KindDef[] = DEFAULT_KINDS,
): Escalation {
  return {
    headline: '手順にレビューが無い。どうするか',
    background: `実装済みの変更があるのに、この種類の手順にはレビューがありません（今の種類: ${kind ? kindName(kinds, kind) : '未判定'}）。このまま進めると、変更は AI レビューを通らないまま残ります。`,
    question: 'どうしますか？',
    options: [
      {
        label: '種類を元に戻してレビューする',
        consequence:
          '画面で種類を元に戻してから返信すると、実装のレビューから続けます。',
      },
      {
        label: REVIEW_GAP_REPORT_LABEL,
        consequence:
          '作業ブランチの変更は使わず、調べて分かったことの報告に進みます。',
      },
    ],
    recommended: 1,
    recommended_reason:
      '変更をレビューなしで手放さないためです。調査として扱う意図で種類を変えたのなら 2 を選んでください。',
    look_at: [],
  };
}

/**
 * 報告だけの種類（changes: none）で、変更が要ると分かった。変更を届けない決まりなので、種類を広げるかを本人に聞く。
 * 選択肢の文字（WIDEN_LABEL など）は、返答の判定（reply-policy）が文字で見るので固定。
 * from は今の種類の名前、widenTo は広げる先の種類の名前
 */
export function investigationWidenEscalation(
  to: Stage,
  names: { from?: string; widenTo?: string } = {},
): Escalation {
  const from = names.from ?? '調査';
  const widenTo = names.widenTo ?? '機能';
  return {
    headline: `${from}の結果、変更が必要。どうするか`,
    background: `${from}の結果、変更が必要だと判断しました（${name(to)}が要ります）。「${from}」のままでは、コミットも push も PR もできません。`,
    question: 'どうしますか？',
    options: [
      {
        label: WIDEN_LABEL,
        consequence: `種類を「${widenTo}」に広げ、実装とレビューまで進めます。このあと PR を出せるようになります。`,
      },
      {
        label: REPORT_ONLY_LABEL,
        consequence: `種類は「${from}」のまま、分かったことの報告に進みます。`,
      },
    ],
    recommended: 1,
    recommended_reason:
      '調べた結果として変更が要ると分身が判断しているためです。',
    look_at: [],
  };
}

/** 戻る先が無い（今と同じ、または今の手順にも広げた手順にも無い） */
export function noRouteEscalation(stage: Stage, to: Stage): Escalation {
  return {
    headline: `${name(stage)}: 戻る先が無い`,
    background: `${name(stage)}から${name(to)}に戻ろうとしましたが、どの種類の手順にも戻れる道がありません。同じ段階を繰り返さないよう止めました。`,
    question: 'どう進めますか？',
    options: [
      {
        label: '方針を書いて指示する',
        consequence: '下の欄に書いた方針で、分身が同じ段階をやり直します。',
      },
      {
        label: '種類を変えてからやり直す',
        consequence:
          '画面で種類を変えてから返信すると、その種類の手順で続きます。',
      },
    ],
    recommended_reason:
      '戻れない理由は手順の設定か課題の種類にあるので、勧める案はありません。',
    look_at: [],
  };
}
