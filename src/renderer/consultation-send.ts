import {
  currentEscalation,
  parseEscalation,
  type Escalation,
} from './escalation-view';
import { answeredFor } from './home';
import { askGroupOf, type AskGroup } from '../shared/ask-group';
import { closedPrOf, linkedPullRequestOf } from './closed-pr';
import { CLOSED_PR_LINE } from './reply-flow';
import type { RecordedOperation } from '../shared/operations';
import {
  isPermitOption,
  permitKey,
  permitSignature,
  type PermitOffer,
} from '../shared/permit';
import type {
  OpenPullRequestOffer,
  PullRequest,
  TicketComment,
  TicketDetail,
} from '../shared/types';
import {
  answerText,
  blockedSentence,
  explanationRows,
} from './escalation-view';

// まとめた相談の答えを 1 件ずつ送る直前の確かめ。本人が読んだものにしか答えない、という約束をここで守る。
// DOM にも通信にも依存しない純粋な関数。

type Option = Escalation['options'][number];

/** 読み込んだ相談の中身（チケットごと） */
export interface ConsultDetail {
  escalation: TicketComment;
  parsed: Escalation;
  /** 作業ブランチの PR（読めたもの）。マージの確認で、どの PR か、どれだけの変更かを見せるのに使う */
  pullRequests: PullRequest[];
  /** 許可の選択肢があるとき、その中身（コアの記録から。見せる全文と、許可が指す入力の印） */
  permit?: PermitOffer;
  /** いまの確認が見せた操作の全文（コアの記録から。公開コメントにはコマンドの文字が無い） */
  operations?: RecordedOperation[];
  /** 「PR を作って続ける」を出すときの意味（core が GitHub と相談の記録から決めた値） */
  canOpenPullRequest?: OpenPullRequestOffer;
}

/** カードに出した選択肢のうち、答えの中身を決めるところ（これが、送る直前の確認と食い違ったら送らない） */
export interface ShownOption {
  number: number;
  text: string;
  consequence: string;
  needsInput: boolean;
  /** 許可の選択肢のとき、見せた許可の中身の印（permitKey）。読み直したものと違えば送らない */
  permitKey?: string;
  /** マージ確認で表示した PR。作り直された別の PR に答えない */
  pr?: Pick<PullRequest, 'repo' | 'number'>;
}

export type SendCheck =
  | {
      ok: true;
      escalation: TicketComment;
      option: Option;
      /** 読み直した、いまの許可の中身（許可の選択肢のとき） */
      permit?: PermitOffer;
    }
  | { ok: false; reason: string };

const skip = (reason: string): SendCheck => ({ ok: false, reason });

/**
 * 送る直前に読み直したチケット（fresh）で、その 1 件に答えてよいかを決める。
 * - まだ本人の返答待ちで、いまの確認が、カードを描いたときの確認（shownEscalationId）と同じであること
 * - 本人が選んだ番号の選択肢が、そのチケット自身の確認の中にあり、文も「選ぶと」も、カードに出したものと同じであること
 * 送ってはいけないときは、理由を言葉で返す。そのチケットは相談に残り、あとで 1 件ずつ出てくる
 */
export function checkSend(
  shownEscalationId: number,
  shown: ShownOption,
  fresh: Pick<TicketDetail, 'comments' | 'permit' | 'pullRequests'> & {
    ticket: Pick<TicketDetail['ticket'], 'needsHuman' | 'answeredConsultation'>;
  },
): SendCheck {
  if (!fresh.ticket.needsHuman) return skip('もう本人の返答待ちではありません');
  const escalation = currentEscalation(fresh.comments);
  if (!escalation) return skip('相談のコメントが見つかりません');
  // 画面を開き直したあとなど、答えは投稿済みで実行だけが無い相談に、二度目を送らない。答えたのが別の相談なら、この相談は答えていない
  if (answeredFor(fresh.ticket, escalation.id))
    return skip('この相談には、もう答えています');
  if (escalation.id !== shownEscalationId)
    return skip('相談が新しくなっています（読んだものと違います）');
  const parsed = parseEscalation(escalation.body);
  const reason = escalation.marker?.attrs.reason;
  const detail = { parsed, pullRequests: fresh.pullRequests };
  if (closedPrOf(reason, detail)) return skip(CLOSED_PR_LINE);
  if (shown.pr && askGroupOf(reason) === 'merge') {
    const now = pullRequestOf(detail);
    if (now?.repo !== shown.pr.repo || now.number !== shown.pr.number)
      return skip(
        '対象の PR が変わったため、マージの返答は送りませんでした。読み直してください。',
      );
  }
  const own = parsed.options.find((o) => o.number === shown.number);
  if (!own) return skip(`${shown.number} の選択肢が相談に見つかりません`);
  if (own.text !== shown.text)
    return skip(`${shown.number} の選択肢の文が、見せたものと違います`);
  if (own.consequence !== shown.consequence)
    return skip(`${shown.number} の「選ぶと」が、見せたものと違います`);
  if (own.needsInput !== shown.needsInput)
    return skip(`${shown.number} の入力欄の有無が、見せたものと違います`);
  // 許可は、見せた操作の全文と同じものにだけ。読み直したときに操作が変わっていたら、許可しない
  if (
    shown.permitKey !== undefined &&
    (!fresh.permit ||
      fresh.permit.option !== shown.number ||
      permitKey(fresh.permit) !== shown.permitKey)
  )
    return skip('許可する操作が、見せたものと違います（許可しませんでした）');
  return {
    ok: true,
    escalation,
    option: own,
    ...(shown.permitKey !== undefined && fresh.permit
      ? { permit: fresh.permit }
      : {}),
  };
}

/** まとめた相談の 1 件ごとに、本人が何に「はい」と言うのかを見せるための文 */
export interface LineFacts {
  /** マージの確認なら PR の番号と変更の大きさ、許可の確認なら止めた操作の 1 文 */
  agree?: string;
  /** 分身の説明（したかったことと代わりにしたこと）。許可の確認で、本人が何に「はい」と言うのかの理由になる */
  explained?: string;
  /** そのチケットの背景。チケットごとに違うときだけ */
  background?: string;
}

/**
 * 確認が見せている PR。指している PR が開いていればそれ、無ければ開いている PR が 1 つだけのときそれ、無ければ指している PR。
 * 指している PR が閉じ、同じブランチに作り直した PR が開いているとき、core が着地で見るのは開いている方なので、画面もそちらを言う
 */
export function pullRequestOf(
  d: Pick<ConsultDetail, 'parsed' | 'pullRequests'>,
): PullRequest | undefined {
  const linked = linkedPullRequestOf(d);
  const isOpen = (p: PullRequest) => p.state === 'open' || p.state === 'draft';
  if (linked && isOpen(linked)) return linked;
  const open = d.pullRequests.filter(isOpen);
  return open.length === 1 ? open[0] : linked;
}

export function lineFacts(
  group: AskGroup,
  details: (ConsultDetail | undefined)[],
): LineFacts[] {
  const backgrounds = details.map((d) => d?.parsed.background.trim() ?? '');
  const differ = backgrounds.some((b) => b !== backgrounds[0]);
  return details.map((d, i) => {
    let agree: string | undefined;
    if (d && group === 'merge') {
      const pr = pullRequestOf(d);
      if (pr) agree = `PR #${pr.number}（+${pr.additions} / −${pr.deletions}）`;
    } else if (d && group === 'permission' && d.parsed.blocked) {
      agree = blockedSentence(
        d.parsed.blocked,
        d.escalation.marker?.attrs.reason,
      );
    }
    return {
      ...(agree ? { agree } : {}),
      ...(d?.parsed.explanations?.length
        ? {
            explained: d.parsed.explanations
              .flatMap(explanationRows)
              .join(' / '),
          }
        : {}),
      ...(differ && backgrounds[i] ? { background: backgrounds[i] } : {}),
    };
  });
}

/**
 * まとめた相談の 1 件の行に出す文（順に）。見出し（「何に答えるのか」があれば出さない）、何に答えるのか、
 * 許可の確認なら分身の説明（したかったこと・代わりにしたこと）、チケットごとに違う背景、読めなかった理由
 */
export function lineNotes(
  f: LineFacts | undefined,
  o: {
    bundle: boolean;
    group: AskGroup;
    headline?: string;
    failure?: string;
  },
): (string | undefined)[] {
  return [
    o.bundle && !f?.agree ? o.headline : undefined,
    // 単独の許可の確認は、下の「止めた操作」と同じ文になる
    o.bundle || o.group !== 'permission' ? f?.agree : undefined,
    o.bundle && o.group === 'permission' ? f?.explained : undefined,
    f?.background,
    o.failure ? `相談の中身を読めませんでした: ${o.failure}` : undefined,
  ];
}

export type SendPlan =
  | {
      ok: true;
      /** answerTicket に渡す返答 */
      text: string;
      escalationId: number;
      /** 許可の選択肢のときだけ、その番号 */
      permitOption: number | undefined;
    }
  | { ok: false; reason: string };

/**
 * ボタンで 1 件に答える直前の確かめと、送る返答の組み立て（通信しない）。
 * read は本人が見たときの中身、fresh は送る直前に読み直したチケット。seen は、まとめた相談の先頭で見せた許可の操作の印。
 * 許可は、最初に見せた操作と同じものを持つチケットにだけ（1 回の操作で、違う操作を許可しない）
 */
export function planSend(
  pick: Option,
  seen: string | undefined,
  read: ConsultDetail,
  fresh: Parameters<typeof checkSend>[2],
): SendPlan {
  const isPermit = isPermitOption(pick);
  if (isPermit && (!read.permit || permitSignature(read.permit) !== seen))
    return {
      ok: false,
      reason: '許可する操作が、見せたものと違うので、許可しませんでした',
    };
  const check = checkSend(
    read.escalation.id,
    {
      number: pick.number,
      text: pick.text,
      consequence: pick.consequence,
      needsInput: pick.needsInput,
      pr: pullRequestOf(read),
      ...(isPermit && read.permit ? { permitKey: permitKey(read.permit) } : {}),
    },
    fresh,
  );
  if (!check.ok) return check;
  return {
    ok: true,
    // 許可の中身は、コアが止めたときに残した記録から作る。送るのは選択肢の行だけ（補足を付けない）
    text: answerText(check.option, ''),
    escalationId: check.escalation.id,
    permitOption:
      isPermit && check.permit?.option === check.option.number
        ? check.option.number
        : undefined,
  };
}
