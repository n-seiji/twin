import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { costStatus, monthlyAllowance, recordCost } from '../src/core/costs';
import { TwinHome } from '../src/core/home';

const now = new Date('2026-12-15T00:00:00Z');
const row = (costUsd: number, at = now.toISOString()) => ({
  ticket: 'chat',
  role: 'chat' as const,
  costUsd,
  at,
  turns: 1,
  ok: true,
});
let home: TwinHome, file: string;
beforeEach(() => {
  home = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-costs-')));
  home.ensure();
  file = home.file('runs.jsonl');
});
afterEach(() => vi.restoreAllMocks());

it('BOM、過去の壊れた行、過去の行に挟まれた日付不明の行を除き、途中で切れた金額を拾う', () => {
  const past = JSON.stringify(row(5, '2026-10-31T00:00:00Z'));
  fs.writeFileSync(
    file,
    [
      '\ufeff' + past,
      '{"ticket":',
      past,
      '{"at":"2026-11-02","costUsd":8,',
      JSON.stringify(row(1)),
      '{"costUsd":2.5,"at":"2026-12-',
      '{"costUsd":"3",',
    ].join('\r\n'),
  );
  expect(costStatus(home, now)).toEqual({ spentThisMonthUsd: 6.5 });
});
const PAST = '2026-11-10T00:00:00.000Z';
/** 旧版の追記が、印の所まで書いて途中で切れたもの */
const torn = (cost: number, upto: string, at?: string) => {
  const line = JSON.stringify({
    ticket: 'me/app#1',
    stage: 'problem',
    role: 'lead',
    ok: true,
    costUsd: cost,
    turns: 1,
    at: at ?? now.toISOString(),
  });
  return line.slice(0, line.indexOf(upto) + upto.length);
};
it.each([
  [
    '過去の行に今月が続く',
    [torn(5, '"at":"2026-11', PAST) + JSON.stringify({ ...row(90) })],
    90,
  ],
  ['今月の行に今月が続く', [torn(5, '"turns":1') + JSON.stringify(row(2))], 7],
  [
    '先頭が切れ、次は過去の月',
    [
      torn(5, '"costUsd":5,', PAST),
      JSON.stringify(row(3, PAST)),
      JSON.stringify(row(1)),
    ],
    1,
  ],
  [
    '日付の無い正常な行',
    [
      '{"costUsd":5}',
      JSON.stringify(row(5, '2026-13-01')),
      JSON.stringify(row(1)),
    ],
    1,
  ],
] as const)('壊れた記録も 1 件ずつ数える: %s', (_, lines, spent) => {
  fs.writeFileSync(file, lines.join('\n'));
  expect(costStatus(home, now)).toEqual({ spentThisMonthUsd: spent });
});
it.each([
  [
    '額の前で切れた行に続く',
    torn(5, '"role":"le') + JSON.stringify(row(2)),
    12,
  ],
  ['額の途中の桁で切れた', torn(12.34, '"costUsd":1'), 10],
] as const)('額を読めない記録は見積もって知らせる: %s', (_, line, spent) => {
  fs.writeFileSync(file, line);
  expect(costStatus(home, now)).toMatchObject({
    spentThisMonthUsd: spent,
    costWarning: expect.stringContaining('1 件'),
  });
});
it('今月かもしれない行だけを実行上限で見積もり、行番号と絶対パスを出し、修復後は消す', () => {
  const config = home.loadConfig();
  home.saveConfig({
    ...config,
    claude: { ...config.claude, run_budget_usd: 7, monthly_budget_usd: 14 },
  });
  fs.writeFileSync(file, '{"at":"2026-12-01",\n\n{"costUsd":\n');
  const state = costStatus(home, now);
  expect(state.spentThisMonthUsd).toBe(14);
  expect(state.costWarning).toContain(file);
  expect(state.costWarning).toMatch(/2 件.*多め.*1、3 行目/);
  expect(monthlyAllowance(home, now, '止めます').error).toMatch(/多め.*確認/);
  fs.writeFileSync(file, JSON.stringify(row(1)));
  expect(costStatus(home, now)).toEqual({ spentThisMonthUsd: 1 });
});
it.each(['フォルダ', 'リンク切れ', '循環', 'データフォルダ'])(
  '%s の原因を案内し、0 ドルにしない',
  (kind) => {
    if (kind === 'フォルダ') fs.mkdirSync(file);
    if (kind === 'リンク切れ') fs.symlinkSync(home.file('absent'), file);
    if (kind === '循環') fs.symlinkSync(file, file);
    if (kind === 'データフォルダ') fs.renameSync(home.dir, home.dir + '-moved');
    expect(costStatus(home, now)).toMatchObject({
      spentThisMonthUsd: null,
      costFile: file,
      costError: expect.stringContaining(kind),
    });
  },
);
it.each(['通常', 'リンク先'])(
  '保存先のフォルダの権限を確かめる（%s）',
  (kind) => {
    const target = kind === '通常' ? file : home.file('state', 'cost');
    fs.writeFileSync(target, JSON.stringify(row(2)));
    if (target !== file) fs.symlinkSync(target, file);
    const dir = path.dirname(target);
    fs.chmodSync(dir, 0o500);
    try {
      expect(costStatus(home, now)).toMatchObject({
        spentThisMonthUsd: 2,
        costError: expect.stringContaining('書き込み権限'),
      });
    } finally {
      fs.chmodSync(dir, 0o700);
    }
    recordCost(home, row(3));
    expect(fs.lstatSync(file).isSymbolicLink()).toBe(target !== file);
    expect(costStatus(home, now)).toEqual({ spentThisMonthUsd: 5 });
  },
);
it('空き容量がないときは権限変更を勧めない', () => {
  vi.spyOn(fs, 'statfsSync').mockReturnValue({
    ...fs.statfsSync(home.dir),
    bavail: 0,
  });
  const { costError } = costStatus(home, now);
  expect(costError).toContain('空き容量');
  expect(costError).not.toContain('権限');
});
it('部分的に保存が成功しても元の日時と順番で一度ずつ数える', () => {
  const records = [row(2, '2026-11-30T23:59:59Z'), row(3), row(4)];
  const append = home.appendJsonl.bind(home);
  const spy = vi.spyOn(home, 'appendJsonl').mockImplementation(() => {
    throw new Error('容量不足');
  });
  for (const r of records) recordCost(home, r);
  expect(costStatus(home, now).spentThisMonthUsd).toBe(7);
  spy.mockImplementationOnce(append);
  expect(costStatus(home, now).spentThisMonthUsd).toBe(7);
  expect(home.readJsonl('runs.jsonl')).toEqual(records.slice(0, 1));
  spy.mockRestore();
  expect(costStatus(home, now)).toEqual({ spentThisMonthUsd: 7 });
  expect(costStatus(home, new Date(records[0]!.at))).toEqual({
    spentThisMonthUsd: 2,
  });
  expect(home.readJsonl('runs.jsonl')).toEqual(records);
});
