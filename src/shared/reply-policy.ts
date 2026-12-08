import type { REASON_POLICY } from './ask-group';
import { PERMIT_OPTION_TEXT } from './permit';

/**
 * 本人が打った文で選んでよい選択肢と、確定のボタンを押さないと選べない選択肢の決め（Node にも DOM にも依存しない）。
 * 文から選択肢を当てるのはモデルで、モデルは間違えうる。相談の文面も分身（信用できない文字）が書くことがある。
 * なので、実行を伴う選択肢は、モデルが何を言っても言葉では選ばせない（ボタンだけ）。
 *
 * 見分けに使うのは、プログラムが知っている事実だけ: 相談の reason（core の記録のもの。コメントの印は誰でも書けるので使わない）と、
 * その reason の確認を組んだプログラムの文面。モデルが書いた選択肢の文面からは役割を読まない。
 * 役割が分からなければボタンだけにする（reason が分からない、表に無い文面、など）。
 * 表にない文面を足し忘れても、ボタンで選べなくなるだけで、言葉で実行が起きることはない
 */

/** 着地の確認の「マージする」。選ぶとマージが起きる */
export const MERGE_LABEL = 'マージする';
/** 「PR を作れなかった」の「もう一度試す」。選ぶとアプリが PR を作る。core/pull-request.ts の選択肢の文と答えの読み戻しも、この定数を使う */
export const PR_RETRY_LABEL = 'もう一度試す';
/** 「閉じた PR がある」の「PR を再オープンした」。選ぶとアプリが PR を確かめて続ける。core/pull-request.ts と共通 */
export const PR_REOPENED_LABEL = 'PR を再オープンした';

/**
 * どの reason でも、言葉では選べない文面。実行を伴う（マージ、許可して実行、PR の作成）か、
 * 費用や権限を広げる（ターン数の上限を上げる、調査を機能に広げる）もの
 */
export const GATED_LABELS: readonly string[] = [
  MERGE_LABEL,
  PERMIT_OPTION_TEXT,
  PR_RETRY_LABEL,
  PR_REOPENED_LABEL,
  '上限を上げて続ける',
  '機能として進める',
];

export type ReplyRule =
  /** 文面を分身が書く。実行を伴う文面（GATED_LABELS）のほかは、言葉で選べる */
  | { options: 'agent' }
  /** プログラムが文面を決めている。text にある文面だけ言葉で選べる。button は、確定のボタンで選ぶ文面（読み手のための控え） */
  | {
      options: 'fixed';
      text: readonly string[];
      button: readonly string[];
    };

const WRITE = '方針を書いて指示する';
const INSTRUCT = '方針を指示する（返信に書く）';
const FIX = '直してほしい点を書く';
const WRITE_POLICY = '方針を書く';
const CLOSE = 'マージしないで終える';

/** ガードが止めた操作の許可の確認（escalation-fallbacks.ts の blockedEscalation） */
const PERMISSION: ReplyRule = {
  options: 'fixed',
  text: [
    'この操作なしで続ける',
    'この操作なしで続けさせる',
    '自分で実行してから続けさせる',
    WRITE,
  ],
  button: [PERMIT_OPTION_TEXT],
};

/**
 * 相談の reason ごとの決め。REASON_POLICY と同じ reason を、すべて決める
 * （新しい reason を足したら、型と test/reply-policy.test.ts が、ここを決めるまで通らない）
 */
export const REPLY_POLICY = {
  merge: {
    options: 'fixed',
    text: [FIX, CLOSE],
    button: [MERGE_LABEL],
  },
  merge_head: {
    options: 'fixed',
    text: ['もう一度レビューさせる', 'そのまま確認する'],
    button: [],
  },
  merge_blocked: { options: 'fixed', text: [FIX, CLOSE], button: [] },
  open_pr: PERMISSION,
  merge_to_base: PERMISSION,
  deploy: PERMISSION,
  payment: PERMISSION,
  data_deletion: PERMISSION,
  external_send: PERMISSION,
  agent: { options: 'agent' },
  low_confidence: { options: 'agent' },
  wontdo: { options: 'agent' },
  review_gap: {
    options: 'fixed',
    text: ['種類を元に戻してレビューする', '変更を捨てて調査として報告する'],
    button: [],
  },
  review_blocked: {
    options: 'fixed',
    text: [
      '分身に片付けさせる（もう一度）',
      '自分で片付けてから続ける',
      WRITE_POLICY,
      '確かめたので、もう一度実行する',
      FIX,
    ],
    button: [],
  },
  reviewer: {
    options: 'fixed',
    text: ['このまま進める', INSTRUCT],
    button: [],
  },
  disagreement: {
    options: 'fixed',
    text: ['実装役の案で進める', 'レビュアーの指摘に従う', INSTRUCT],
    button: [],
  },
  max_turns: {
    options: 'fixed',
    text: ['ここまでの内容で次に進める', INSTRUCT],
    button: ['上限を上げて続ける'],
  },
  no_route: {
    options: 'fixed',
    text: [WRITE, '種類を変えてからやり直す'],
    button: [],
  },
  investigation_widen: {
    options: 'fixed',
    text: ['報告だけで終える'],
    button: ['機能として進める'],
  },
  pr_failed: { options: 'fixed', text: [WRITE], button: [PR_RETRY_LABEL] },
  pr_closed: { options: 'fixed', text: [WRITE], button: [PR_REOPENED_LABEL] },
  request_cap: {
    options: 'fixed',
    text: ['この操作なしで続ける', WRITE],
    button: [],
  },
} as const satisfies Record<keyof typeof REASON_POLICY, ReplyRule>;

/**
 * この reason の確認の、この文面の選択肢を、打った文で選んでよいか。
 * reason は core の記録のもの（記録が無ければ undefined。そのときは、何も言葉では選ばせない）。
 * optionText は、確認のコメントから読んだ選択肢の文面
 */
export function textChoosable(
  reason: string | undefined,
  optionText: string,
): boolean {
  if (GATED_LABELS.includes(optionText)) return false;
  if (WRITE_LABELS.includes(optionText)) return true;
  if (reason === undefined || !Object.hasOwn(REPLY_POLICY, reason))
    return false;
  const rule: ReplyRule = REPLY_POLICY[reason as keyof typeof REPLY_POLICY];
  return rule.options === 'agent' || rule.text.includes(optionText);
}

/**
 * 書くだけの選択肢（選ぶと、書いた文を持って続けるだけ。何も実行しない）の、プログラムが知っている文面。
 * 記録が無い確認（別の Mac、古い確認）でも、この文面そのものなら文で選べる。ボタンで選べない（書く欄が要る）ので、
 * 文で選べないと、どこからも選べなくなるため。文面が少しでも違えば、役割が分からないので選べない
 */
export const WRITE_LABELS: readonly string[] = [
  WRITE,
  INSTRUCT,
  WRITE_POLICY,
  FIX,
];

/** 書いて答える選択肢か（入力が要る、「方針を書いて指示する」の形、「…を書く」）。確定のボタンではなく、文で答える */
export const isWriteOption = (o: {
  text: string;
  needsInput: boolean;
}): boolean => o.needsInput || /方針.*指示/.test(o.text) || /書く/.test(o.text);

/**
 * 確定のボタンを付ける選択肢か。言葉で選べないもの（実行を伴う、記録が無い、文面が表に無い）に付ける。
 * 書いて答える選択肢には付けない（文で答える）。core が文では選べないと返した選択肢と、文面が書き換わった確認では、全部に付ける
 */
export function needsButton(
  o: { number: number; text: string; needsInput: boolean },
  reason: string | undefined,
  forced: { all: boolean; options: ReadonlySet<number> },
): boolean {
  if (isWriteOption(o)) return false;
  return (
    o.text === PERMIT_OPTION_TEXT ||
    !textChoosable(reason, o.text) ||
    forced.all ||
    forced.options.has(o.number)
  );
}

/** 選択肢を選ばず、打った文を渡すときの行き先 */
export type DirectionRoute =
  /** 方針として、そのまま渡す */
  | { kind: 'direction' }
  /** この番号の「書く」選択肢に、入力として渡す */
  | { kind: 'option'; number: number }
  /** 渡せない（文が読まれない、または読まれ方が違う）。固定の聞き返しにする */
  | { kind: 'unclear' };

/**
 * 選択肢のどれも選ばない文の行き先を、相談の reason から決める。
 * 着地の確認（merge、merge_blocked）は、返答の 1 行目が選択肢でなければ「直す」に倒れ、書いた文は修正の依頼として使われるので、
 * 同じ形になる「直してほしい点を書く」に渡す。merge_head は、選択肢でない返答は文を読まずに再レビューに倒れるので、文を渡せない。
 * それ以外は、分身が返答の全文を読むだけで、選択肢を読む仕組みが無い（PR の作り直しの合図と許可は、別の形の返答だけを読む）
 */
export function directionRoute(
  reason: string | undefined,
  options: { number: number; text: string; needsInput: boolean }[],
): DirectionRoute {
  if (reason === 'merge' || reason === 'merge_blocked') {
    const fix = options.find((o) => o.text === FIX && o.needsInput);
    return fix ? { kind: 'option', number: fix.number } : { kind: 'unclear' };
  }
  if (reason === 'merge_head') return { kind: 'unclear' };
  return { kind: 'direction' };
}
