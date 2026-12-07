import type { RunState, RunStatus, Ticket } from '../shared/types';
import { errorText } from './dom';

// まとめた相談の答えを、チケットごとに 1 件ずつ送る。送る道は、チケットの画面と同じ answerTicket 1 つだけ（core には何も足さない）。
// 答えると続けて実行が始まり、同時に動かせるのは 1 つだけなので、その実行が終わるのを待ってから次を送る。

export type ItemState =
  | 'waiting'
  | 'running'
  | 'done'
  | 'failed'
  /** 送る直前の確かめで、答えなかった（相談に残る）。次のチケットには進む */
  | 'skipped'
  /** 実行が時間内に終わらず、待つのをやめた。実行はまだ動いている */
  | 'timeout'
  | 'untried';

/** 1 件の答えが始めた実行を待つ上限。これを超えたら、そこで止めて、まだ動いていることを言う */
export const RUN_WAIT_MAX_MS = 30 * 60_000;
export const RUN_POLL_MS = 2_000;

/** 送らないと決めた理由（送る直前の確かめで見つけた食い違い）。state は skipped になり、まとめの続きは進む */
export class SkipSend extends Error {}

export interface ApplyItem {
  ticket: Ticket;
  /** そのチケット自身の確認に、そのチケット自身の選択肢で答える。送ってはいけないときは SkipSend を投げる */
  send: () => Promise<RunState>;
}

export interface ApplyProgress {
  ticket: Ticket;
  state: ItemState;
  note?: string;
}

/** そのチケットの実行の終わり方。status が無いのは、終わりは見えたが、そのチケットの結果は分からなかったとき */
export type RunOutcome =
  | { kind: 'finished'; status?: RunStatus }
  | { kind: 'timeout' };

export interface ApplyDeps {
  /** いま動いている実行のチケット（無ければ undefined） */
  runningNow: () => Promise<string | undefined>;
  /** そのチケットの実行が終わるのを待つ */
  waitRun: (ticketId: string) => Promise<RunOutcome>;
}

/** 実行がここで終わったら、次のチケットに進まない */
const STOPPING: RunStatus[] = ['failed', 'budget', 'canceled'];

export async function applyInOrder(
  items: ApplyItem[],
  deps: ApplyDeps,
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
      // ほかの実行が動いているあいだは、次を始めない（始めても core に断られる）
      const busy = await deps.runningNow();
      if (busy) {
        set(index, {
          state: 'untried',
          note: `別の実行（${busy}）が動いているので、始めませんでした`,
        });
        break;
      }
      const started = await item.send();
      // 答えが始めた実行はそのチケットのもの。別のチケットが動いているなら、結果を取り違えるので止める
      if (started.running && started.running !== item.ticket.id) {
        set(index, {
          state: 'failed',
          note: `答えは送れましたが、別の実行（${started.running}）が動いています`,
        });
        break;
      }
      const outcome: RunOutcome = started.running
        ? await deps.waitRun(item.ticket.id)
        : {
            kind: 'finished',
            status:
              started.lastStatus?.ticket === item.ticket.id
                ? started.lastStatus.status
                : undefined,
          };
      if (outcome.kind === 'timeout') {
        set(index, {
          state: 'timeout',
          note: '答えは送れましたが、実行がまだ終わっていません',
        });
        break;
      }
      if (outcome.status && STOPPING.includes(outcome.status)) {
        set(index, {
          state: 'failed',
          note: `答えは送れましたが、実行が止まりました（${outcome.status}）`,
        });
        break;
      }
      if (started.running && !outcome.status) {
        set(index, {
          state: 'failed',
          note: '答えは送れましたが、実行がどう終わったか確かめられませんでした',
        });
        break;
      }
      set(index, { state: 'done' });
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

export interface WaitRunDeps {
  /** 実行の状態の変化を受け取る。戻り値で受け取りをやめる */
  subscribe: (listener: (s: RunState) => void) => () => void;
  read: () => Promise<RunState>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  maxMs?: number;
  pollMs?: number;
}

/**
 * そのチケットの実行が終わるのを待つ。終わりは、実行の状態の通知（無ければ定期的に読んだ状態）で、
 * 動いているチケットが変わったときに決め、結果は、直近の結果がそのチケットのものであるときだけ使う
 * （ほかのチケットの結果を、このチケットの結果にしない）。上限を超えたら timeout
 */
export async function waitForRun(
  ticketId: string,
  deps: WaitRunDeps,
): Promise<RunOutcome> {
  const maxMs = deps.maxMs ?? RUN_WAIT_MAX_MS;
  const pollMs = deps.pollMs ?? RUN_POLL_MS;
  const started = deps.now();
  let result: RunOutcome | undefined;
  const look = (s: RunState) => {
    if (result || s.running === ticketId) return;
    result = {
      kind: 'finished',
      status:
        s.lastStatus?.ticket === ticketId ? s.lastStatus.status : undefined,
    };
  };
  const unsubscribe = deps.subscribe(look);
  try {
    while (!result) {
      look(await deps.read());
      if (result) break;
      if (deps.now() - started >= maxMs) return { kind: 'timeout' };
      await deps.sleep(pollMs);
    }
    return result;
  } finally {
    unsubscribe();
  }
}

/** 結果を、済み・失敗・まだのチケット番号で言う。無い項目は出さない */
export function summarizeApply(progress: ApplyProgress[]): string[] {
  const of = (state: ItemState) => progress.filter((p) => p.state === state);
  const nums = (ps: ApplyProgress[]) =>
    ps.map((p) => `#${p.ticket.number}`).join('、');
  const done = of('done');
  const untried = of('untried');
  const timeout = of('timeout');
  return [
    done.length ? `答えた: ${nums(done)}` : '',
    ...of('skipped').map(
      (p) =>
        `答えなかった（相談に残っています）: #${p.ticket.number}（${p.note ?? '理由は不明です'}）`,
    ),
    ...of('failed').map(
      (p) =>
        `答えられなかった: #${p.ticket.number}（${p.note ?? '理由は不明です'}）`,
    ),
    ...timeout.map(
      (p) =>
        `#${p.ticket.number} の実行が、時間内に終わりませんでした。まだ動いています。ここで止めたので、残りは答えていません`,
    ),
    untried.length
      ? `まだ答えていない（相談に残っています）: ${nums(untried)}`
      : '',
    ...untried
      .filter((p) => p.note)
      .map((p) => `#${p.ticket.number}: ${p.note}`),
  ].filter(Boolean);
}
