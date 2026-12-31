import fs from 'node:fs';
import path from 'node:path';
import { writeAdvice } from './atomic-file';
import type { Stage, TwinConfig, Overview } from '../shared/types';
import type { TwinHome } from './home';

type RunRecord = {
  ticket: string;
  ok: boolean;
  costUsd: number;
  turns: number;
  at: string;
} & (
  | { stage: Stage; role: 'lead' | 'reviewer' | 'triage' }
  /** 「分身に聞く」の質問、優先度の補完（4.8）、相談の前の検討（11.4）。チケットの実行ではないので、段階が無い */
  | { stage?: undefined; role: 'chat' | 'priority' | 'panel' | 'profile' }
);

const file = 'runs.jsonl';
const unsaved = '未保存分はアプリを閉じると失われます。';
const pending = new WeakMap<TwinHome, RunRecord[]>();

function flush(home: TwinHome, rows: RunRecord[]) {
  while (rows.length) {
    home.appendJsonl(file, rows[0], {
      what: '費用',
      impact: unsaved,
    });
    rows.shift();
  }
}

export function recordCost(home: TwinHome, row: RunRecord) {
  const rows = pending.get(home) ?? [];
  rows.push(row);
  pending.set(home, rows);
  try {
    flush(home, rows);
  } catch {
    // 完了した回答は返し、次の集計で保存だけを再試行する。
  }
}

function amount(value: unknown) {
  if (typeof value !== 'number' && typeof value !== 'string') return;
  if (typeof value === 'string' && !value.trim()) return;
  const cost = Number(value);
  return Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}

function readRecord(text: string) {
  try {
    const row = JSON.parse(text);
    return {
      at: typeof row?.at === 'string' ? row.at : '',
      cost: amount(row?.costUsd) ?? 0,
      intact: true,
    };
  } catch {
    // 途中で切れた記録でも、書き終わった項目は使える。後ろに区切りの無い額は、途中の桁で切れたかもしれないので使わない。
    const at = /"at"\s*:\s*"([^"]*)/.exec(text)?.[1] ?? '';
    const raw = /"costUsd"\s*:\s*(?:"([^"]*)"|([^\s,}]+))\s*[,}]/.exec(text);
    return { at, cost: amount(raw?.[1] ?? raw?.[2]), intact: false };
  }
}

/** 旧版は切れた行に改行を足さず次を追記したので、1 行に続いた記録は 1 件ずつに分けて読む */
function readLine(line: string) {
  const row = readRecord(line);
  return row.intact ? [row] : line.split(/(?=\{"ticket":)/).map(readRecord);
}

function sumCosts(contents: string, month: string) {
  let known = 0;
  const estimated: number[] = [];
  // 先頭の壊れた行は、次の正常な行が過去の月なら過去のもの
  let previousPast = true;
  let undated: { line: number; cost?: number }[] = [];
  const count = (line: number, cost?: number) => {
    if (cost === undefined) estimated.push(line);
    else known += cost;
  };
  const resolveUndated = (nextPast: boolean) => {
    if (!(previousPast && nextPast))
      for (const row of undated) count(row.line, row.cost);
    undated = [];
  };
  for (const [index, line] of contents.split('\n').entries()) {
    if (!line.trim()) continue;
    for (const { at, cost, intact } of readLine(line.trim())) {
      const date = /^\d{4}-(?:0[1-9]|1[0-2])/.exec(at)?.[0];
      if (!date) {
        if (!intact) undated.push({ line: index + 1, cost });
        continue;
      }
      if (intact) {
        resolveUndated(date < month);
        previousPast = date < month;
      }
      if (date === month || (!intact && date > month)) count(index + 1, cost);
    }
  }
  resolveUndated(false);
  return { known, estimated };
}

function readCosts(name: string) {
  const entry = fs.lstatSync(name, { throwIfNoEntry: false });
  if (!entry) {
    if (
      !fs.statSync(path.dirname(name), { throwIfNoEntry: false })?.isDirectory()
    )
      return {
        error:
          'データフォルダがありません。保存先を確認してフォルダを復元してください。',
      };
    return { target: name, contents: '', exists: false };
  }
  const target = fs.realpathSync(name);
  if (!fs.statSync(target).isFile())
    return {
      error:
        '同名のフォルダなどを移動し、費用の記録ファイルを復元してください。',
    };
  return { target, contents: fs.readFileSync(target, 'utf8'), exists: true };
}

function readAdvice(error: unknown) {
  switch ((error as NodeJS.ErrnoException)?.code) {
    case 'ELOOP':
      return 'リンクが循環しています。リンク先を確認してください。';
    case 'ENOENT':
      return 'リンク切れです。リンク先のファイルを復元してください。';
    case 'ENOTDIR':
      return writeAdvice('ENOTDIR');
    default:
      return 'ファイルとフォルダの読み取り権限を確認してください。';
  }
}

function saveProblem(source: {
  target: string;
  contents: string;
  exists: boolean;
}) {
  const { target, contents, exists } = source;
  try {
    if (exists) fs.accessSync(target, fs.constants.W_OK);
    const dir = path.dirname(target);
    fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK);
    const space = fs.statfsSync(dir);
    if (space.bavail * space.bsize <= Buffer.byteLength(contents))
      return writeAdvice('ENOSPC');
  } catch (error) {
    return writeAdvice((error as NodeJS.ErrnoException)?.code);
  }
}

type CostStatus = Pick<
  Overview,
  'spentThisMonthUsd' | 'costError' | 'costWarning' | 'costFile'
>;

export function costStatus(
  home: TwinHome,
  now = new Date(),
  settings?: TwinConfig['claude'],
): CostStatus {
  const month = now.toISOString().slice(0, 7);
  const rows = pending.get(home) ?? [];
  const name = path.resolve(home.file(file));
  let source;
  try {
    source = readCosts(name);
  } catch (error) {
    source = { error: readAdvice(error) };
  }
  if (source.error !== undefined)
    return {
      spentThisMonthUsd: null,
      costError: `費用を集計できません。${source.error}${rows.length ? unsaved : ''}`,
      costFile: name,
    };

  const { known, estimated } = sumCosts(source.contents, month);
  const status: CostStatus = { spentThisMonthUsd: known };
  let spent = known;
  for (const row of rows)
    if (row.at.startsWith(month)) spent += amount(row.costUsd) ?? 0;
  if (estimated.length) {
    const config = settings ?? home.loadConfig().claude;
    const charge = config.run_budget_usd;
    const total = spent + estimated.length * charge;
    status.costWarning = `読めない行が ${estimated.length} 件あり、多めに数えています（1 件 $${charge}）。${name} の ${estimated.sort((a, b) => a - b).join('、')} 行目を確認し、修正するか不要な行を削除してください。`;
    if (spent < config.monthly_budget_usd && total >= config.monthly_budget_usd)
      status.costError =
        '費用の見積もりを含めると今月の上限に達するため、停止しました。';
    spent = total;
  }
  status.spentThisMonthUsd = spent;
  const problem = saveProblem(source);
  if (problem) {
    status.costError = `費用を保存できません。${problem}${rows.length ? unsaved : ''}`;
    status.costFile = source.target;
    return status;
  }
  try {
    flush(home, rows);
  } catch (error) {
    status.costError =
      error instanceof Error && error.message.includes(unsaved)
        ? error.message
        : `費用を再記録できません。${unsaved}${writeAdvice((error as NodeJS.ErrnoException)?.code)}`;
    status.costFile = source.target;
  }
  return status;
}

export function monthlyAllowance(
  home: TwinHome,
  now: Date,
  blockedWhen: string,
) {
  const config = home.loadConfig().claude;
  const limit = config.monthly_budget_usd;
  const {
    spentThisMonthUsd: spent,
    costError,
    costWarning,
    costFile,
  } = costStatus(home, now, config);
  if (costError || spent === null)
    return {
      status: 'cost_record' as const,
      error:
        (costError ?? '費用を集計できません。') +
        (costWarning ?? '') +
        (costFile ? `（${costFile}）` : ''),
    };
  if (spent >= limit)
    return {
      status: 'budget' as const,
      error: `今月の予算（$${limit}）に達しました（使用 $${spent.toFixed(2)}）。設定で上限を変えるまで${blockedWhen}`,
    };
  return { remaining: limit - spent };
}
