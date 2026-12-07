import type { RunState, RunStatus, Ticket } from '../shared/types';
import { errorText } from './dom';

// まとめた相談の答えを、チケットごとに 1 件ずつ送る。送る道は、チケットの画面と同じ answerTicket 1 つだけ（core には何も足さない）。
// 答えると続けて実行が始まり、同時に動かせるのは 1 つだけなので、実行が終わるのを待ってから次を送る。

export type ItemState = 'waiting' | 'running' | 'done' | 'failed' | 'untried';

export interface ApplyItem {
  ticket: Ticket;
  /** そのチケット自身の確認に、そのチケット自身の選択肢で答える */
  send: () => Promise<RunState>;
}

export interface ApplyProgress {
  ticket: Ticket;
  state: ItemState;
  note?: string;
}

/** 実行がここで終わったら、次のチケットに進まない */
const STOPPING: RunStatus[] = ['failed', 'budget', 'canceled'];

export async function applyInOrder(
  items: ApplyItem[],
  waitIdle: () => Promise<RunState>,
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
      const started = await item.send();
      const finished = started.running ? await waitIdle() : started;
      const last = finished.lastStatus;
      if (last?.ticket === item.ticket.id && STOPPING.includes(last.status)) {
        set(index, {
          state: 'failed',
          note: `答えは送れましたが、実行が止まりました（${last.status}）`,
        });
        break;
      }
      set(index, { state: 'done' });
    } catch (e) {
      set(index, { state: 'failed', note: errorText(e) });
      break;
    }
  }
  progress = progress.map((p) =>
    p.state === 'waiting' ? { ...p, state: 'untried' } : p,
  );
  onChange(progress);
  return progress;
}

/** 結果を、済み・失敗・まだのチケット番号で言う。無い項目は出さない */
export function summarizeApply(progress: ApplyProgress[]): string[] {
  const nums = (state: ItemState) => progress.filter((p) => p.state === state);
  const done = nums('done');
  const failed = nums('failed');
  const untried = nums('untried');
  return [
    done.length
      ? `答えた: ${done.map((p) => `#${p.ticket.number}`).join('、')}`
      : '',
    ...failed.map(
      (p) =>
        `答えられなかった: #${p.ticket.number}（${p.note ?? '理由は不明です'}）`,
    ),
    untried.length
      ? `まだ答えていない（相談に残っています）: ${untried.map((p) => `#${p.ticket.number}`).join('、')}`
      : '',
  ].filter(Boolean);
}
