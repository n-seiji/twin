import type { RunEvent, Stage } from '../shared/types';

export interface RunSummary {
  /** 最新の agent の文（考えていること）と、その後の最新の tool（している操作） */
  current?: { stage?: Stage; thought?: string; action?: string };
  /** stage が同じ連続したイベントのまとまり。同じ stage に戻ってきても別のまとまりにする（時系列を崩さない） */
  stages: { stage?: Stage; entries: RunEvent[] }[];
}

export function summarizeRun(events: RunEvent[]): RunSummary {
  const stages: RunSummary['stages'] = [];
  for (const e of events) {
    const last = stages[stages.length - 1];
    if (last && last.stage === e.stage) last.entries.push(e);
    else stages.push({ stage: e.stage, entries: [e] });
  }

  const thoughtAt = events.findLastIndex((e) => e.kind === 'agent');
  const action = events.slice(thoughtAt + 1).findLast((e) => e.kind === 'tool');
  const thought = thoughtAt >= 0 ? events[thoughtAt] : undefined;
  const source = thought ?? action;
  const current = source
    ? { stage: source.stage, thought: thought?.text, action: action?.text }
    : undefined;
  return { current, stages };
}
