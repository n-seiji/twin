import { CORE_STOPPED, type Ticket } from '../shared/types';
import { errorText } from './dom';

// まとめた相談の答えを、チケットごとに 1 件ずつ送る。送る道は、チケットの画面と同じ answerTicket 1 つだけ（core には何も足さない）。
// 送り終えたら終わり。答えると core が続きの実行を始める（同時に動かせる数が埋まっていれば順番待ちにする）ので、実行の終わりは待たない。
// 待つと、本人は次の相談に答えられないまま、実行の長さの分だけ待たされる。実行の結果は、チケットの面に出る

export type ItemState =
  | 'waiting'
  /** 送っている最中 */
  | 'running'
  | 'done'
  | 'failed'
  /** 送る直前の確かめで、答えなかった（相談に残る）。次のチケットには進む */
  | 'skipped'
  /** 前のチケットが送れず、送らなかった（相談に残る） */
  | 'untried';

/** 送らないと決めた理由（送る直前の確かめで見つけた食い違い）。state は skipped になり、まとめの続きは進む */
export class SkipSend extends Error {}

export interface ApplyItem {
  ticket: Ticket;
  /** そのチケット自身の確認に、そのチケット自身の選択肢で答える。送ってはいけないときは SkipSend を投げる */
  send: () => Promise<void | string>;
}

export interface ApplyProgress {
  ticket: Ticket;
  state: ItemState;
  note?: string;
}

export async function applyInOrder(
  items: ApplyItem[],
  onChange: (progress: ApplyProgress[]) => void,
): Promise<ApplyProgress[]> {
  let progress: ApplyProgress[] = items.map((i) => ({
    ticket: i.ticket,
    state: 'waiting',
  }));
  const set = (index: number, next: Partial<ApplyProgress>) => {
    progress = progress.map((p, i) => (i === index ? { ...p, ...next } : p));
    onChange(progress);
  };
  for (const [index, item] of items.entries()) {
    set(index, { state: 'running' });
    try {
      const note = await item.send();
      set(index, { state: 'done', ...(note ? { note } : {}) });
    } catch (e) {
      if (e instanceof SkipSend) {
        set(index, { state: 'skipped', note: e.message });
        continue;
      }
      set(index, { state: 'failed', note: errorText(e) });
      break;
    }
  }
  progress = progress.map((p) =>
    p.state === 'waiting' || p.state === 'running'
      ? { ...p, state: 'untried' }
      : p,
  );
  onChange(progress);
  return progress;
}

/** 何をしているか。答える（相談への答え）か、片付ける（チケットを閉じる、任せるのをやめる） */
export type ApplyVerb = 'answer' | 'tidy';

const WORDS: Record<
  ApplyVerb,
  { done: string; skipped: string; failed: string; untried: string }
> = {
  answer: {
    done: '答えた',
    skipped: '答えなかった',
    failed: '答えられなかった',
    untried: 'まだ答えていない',
  },
  tidy: {
    done: '片付けた',
    skipped: '片付けなかった',
    failed: '片付けられなかった',
    untried: 'まだ片付けていない',
  },
};

/** 結果を、済み・失敗・まだのチケット番号で言う。無い項目は出さない */
export function summarizeApply(
  progress: ApplyProgress[],
  verb: ApplyVerb = 'answer',
): string[] {
  const w = WORDS[verb];
  const of = (state: ItemState) => progress.filter((p) => p.state === state);
  const nums = (ps: ApplyProgress[]) =>
    ps.map((p) => `#${p.ticket.number}`).join('、');
  const done = of('done');
  const untried = of('untried');
  return [
    done.length ? `${w.done}: ${nums(done)}` : '',
    ...done
      .filter((p) => p.note)
      .map((p) => `注意: #${p.ticket.number}（${p.note}）`),
    ...of('skipped').map(
      (p) =>
        `${w.skipped}（相談に残っています）: #${p.ticket.number}（${p.note ?? '理由は不明です'}）`,
    ),
    ...of('failed').map((p) => {
      const label =
        verb === 'answer' && p.note?.endsWith(CORE_STOPPED)
          ? '返答の結果を確認できません'
          : w.failed;
      return `${label}: #${p.ticket.number}（${p.note ?? '理由は不明です'}）`;
    }),
    untried.length
      ? `${w.untried}（相談に残っています）: ${nums(untried)}`
      : '',
  ].filter(Boolean);
}
