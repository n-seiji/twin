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
 * 「ターン数の上限に達した」の、同じ段階をもう一度進める選択肢。上限（設定 max_turns）は変わらず、同じ段階をもう一度実行するだけ。
 * 1 回の実行ごとの費用の上限（run_budget_usd）まで使うので、迷ったらボタンだけにしておく。core/escalation-fallbacks.ts と共通
 */
export const MAX_TURNS_RERUN_LABEL = '同じ段階をもう一度進める';

/**
 * どの reason でも、言葉では選べない文面。実行を伴う（マージ、許可して実行、PR の作成）か、
 * 費用や権限を広げる（同じ段階をもう一度進めて費用を使う、調査を機能に広げる）もの
 */
export const GATED_LABELS: readonly string[] = [
  MERGE_LABEL,
  PERMIT_OPTION_TEXT,
  PR_RETRY_LABEL,
  PR_REOPENED_LABEL,
  MAX_TURNS_RERUN_LABEL,
  '機能として進める',
  // 仕様の承認。選ぶと実装が始まる
  '承認する',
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

export const WRITE = '方針を書いて指示する';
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
    button: [MAX_TURNS_RERUN_LABEL],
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
  spec_approval: {
    options: 'fixed',
    text: ['直してほしい', 'やめる'],
    button: ['承認する'],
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
  | { kind: 'unclear'; question: string };

/** 方針を渡せない確認の、一般の聞き返し */
const NO_DIRECTION =
  'この確認には、選択肢を選ばずに方針だけを渡すことはできません。番号で選んでください';
const WIDEN_NO_DIRECTION =
  'この確認には、方針だけを渡せません。「機能として進める」は画面のボタンで、「報告だけで終える」は、そう打つか番号で選んでください';
const GAP_NO_DIRECTION =
  'この確認には、方針だけを渡せません。「種類を元に戻してレビューする」か「変更を捨てて調査として報告する」を、番号か内容で選んでください';

type DirectionRule =
  /** 分身が返答の全文を読むだけ。選択肢を選ばない文も、方針として渡してよい */
  | { hold: true; why: string }
  /** この文面の「書く」選択肢に、入力として渡す（その確認が、この形の返答だけを読むため） */
  | { option: string; why: string }
  /** 渡さず、固定の文で聞き返す */
  | { unclear: string; why: string };

const AGENT_READS =
  '次の実行で分身が返答の全文を読むだけで、プログラムが返答から決めることは無い';
const GRANT_ONLY =
  '許可は、アプリが記録した「許可する」の返答からだけ作られる。ほかの返答は許可にならず、分身に伝わるだけ';

/**
 * 選択肢を選ばない文（方針）を、reason ごとにどう扱うか。次の実行が、返答の中身ではなく「返答があること」だけで動く確認では、
 * 方針を渡すと、選んでいない選択肢が実行される。そういう確認は渡さない（聞き返す、または書く選択肢に入れる）。
 * REASON_POLICY の reason を、すべて決める（足したら、型が、ここを決めるまで通らない）。
 * 根拠は core/orchestrator.ts と landing.ts の、返答のあとの動き
 */
export const DIRECTION_POLICY = {
  merge: {
    option: FIX,
    why: '着地は 1 行目が選択肢でなければ「直す」に倒れ、書いた文を修正の依頼にする',
  },
  merge_blocked: {
    option: FIX,
    why: '着地は 1 行目が選択肢でなければ「直す」に倒れ、書いた文を修正の依頼にする',
  },
  merge_head: {
    unclear: NO_DIRECTION,
    why: '選択肢でない返答は、文を読まずに再レビューに倒れるだけ',
  },
  open_pr: { hold: true, why: GRANT_ONLY },
  merge_to_base: { hold: true, why: GRANT_ONLY },
  deploy: { hold: true, why: GRANT_ONLY },
  payment: { hold: true, why: GRANT_ONLY },
  data_deletion: { hold: true, why: GRANT_ONLY },
  external_send: { hold: true, why: GRANT_ONLY },
  agent: { hold: true, why: AGENT_READS },
  low_confidence: { hold: true, why: AGENT_READS },
  wontdo: { hold: true, why: AGENT_READS },
  review_gap: {
    unclear: GAP_NO_DIRECTION,
    why: '飛ばして進むのは「変更を捨てて調査として報告する」を選んだ返答だけ。ほかの返答は、文を読まずにもう一度聞く（orchestrator の chosenFor）',
  },
  review_blocked: {
    hold: true,
    why: '次の実行は PR と作業用のコピーの実際の状態を読み直して決める。返答は分身に伝わる',
  },
  reviewer: {
    hold: true,
    why: '返答のあとはレビューをやり直す（承認は返答では作られない）。返答は分身に伝わる',
  },
  disagreement: {
    option: INSTRUCT,
    why: '指摘の回数が数え直しになるのは、選択肢を選んだ返答のあとだけ（orchestrator の chosenFor）。選ばない文を方針として渡すと、数え直されずに同じ確認がすぐ出るので、「方針を指示する」の入力として渡す。承認は返答では作られない',
  },
  max_turns: {
    hold: true,
    why: '返答は上限を変えない（上限は設定で、本人が変える）。同じ段階を、返答を伝えてやり直す',
  },
  no_route: { hold: true, why: AGENT_READS },
  investigation_widen: {
    unclear: WIDEN_NO_DIRECTION,
    why: '広がるのは、アプリで「機能として進める」を選んだ記録があるときだけ。「報告だけで終える」は報告に進む。ほかの返答は、文を読まずにもう一度聞く（orchestrator の chosenFor）',
  },
  spec_approval: {
    option: '直してほしい',
    why: '承認して実装に進むのは、アプリで「承認する」を選んだ記録があるときだけ（orchestrator の仕様の承認）。選ばない文は、承認でもやめるでもなく、仕様を直す指示として渡す',
  },
  pr_failed: {
    option: WRITE,
    why: '「もう一度試す」以外の返答では、分身が方針を受け取って動くまで PR を作らない。「方針を書いて指示する」の形の返答が、方針を持った実装のやり直しとして読まれる',
  },
  pr_closed: {
    option: WRITE,
    why: '閉じた PR を聞かずに通すのは、「方針を書いて指示する」を選んだ返答だけ（方針を持った実装のやり直し。そのあとでまた聞く）。ほかの返答は、閉じたままならすぐ聞き直す',
  },
  request_cap: { hold: true, why: GRANT_ONLY },
} as const satisfies Record<keyof typeof REASON_POLICY, DirectionRule>;

/**
 * 選択肢のどれも選ばない文の行き先を、相談の reason から決める（DIRECTION_POLICY）。
 * 記録が無い確認（reason が undefined）は、選択肢が読み取れない相談と同じに、方針として渡す。
 * 表に無い reason は、プログラムが何を読むか分からないので渡さない
 */
export function directionRoute(
  reason: string | undefined,
  options: { number: number; text: string; needsInput: boolean }[],
): DirectionRoute {
  if (reason === undefined) return { kind: 'direction' };
  if (!Object.hasOwn(DIRECTION_POLICY, reason))
    return { kind: 'unclear', question: NO_DIRECTION };
  const rule: DirectionRule =
    DIRECTION_POLICY[reason as keyof typeof DIRECTION_POLICY];
  if ('hold' in rule) return { kind: 'direction' };
  if ('unclear' in rule) return { kind: 'unclear', question: rule.unclear };
  const target = options.find(
    (o) => o.text === rule.option && (o.needsInput || isWriteOption(o)),
  );
  return target
    ? { kind: 'option', number: target.number }
    : { kind: 'unclear', question: NO_DIRECTION };
}
