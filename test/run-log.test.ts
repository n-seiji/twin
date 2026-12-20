import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TwinHome } from '../src/core/home';
import { readRunLog } from '../src/core/run-log';

const home = () => {
  const h = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-log-')));
  h.ensure();
  return h;
};
const rec = (ticket: string, event: string, text: string, at: string) => ({
  ticket,
  stage: 'implementation',
  event,
  text,
  at,
});
const NOW = new Date('2026-12-07T09:00:00Z');

describe('readRunLog', () => {
  it('そのチケットの記録だけを、古い順に RunEvent の形で返す', () => {
    const h = home();
    h.appendJsonl(
      'logs/2026-12-06.jsonl',
      rec('me/app#1', 'agent', '考え中', '2026-12-06T23:00:00Z'),
    );
    h.appendJsonl(
      'logs/2026-12-06.jsonl',
      rec('me/app#2', 'agent', '別のチケット', '2026-12-06T23:01:00Z'),
    );
    h.appendJsonl(
      'logs/2026-12-07.jsonl',
      rec('me/app#1', 'tool', 'Bash ls', '2026-12-07T00:10:00Z'),
    );
    expect(readRunLog(h, 'me/app#1', NOW)).toEqual([
      {
        ticket: 'me/app#1',
        stage: 'implementation',
        kind: 'agent',
        text: '考え中',
        at: '2026-12-06T23:00:00Z',
      },
      {
        ticket: 'me/app#1',
        stage: 'implementation',
        kind: 'tool',
        text: 'Bash ls',
        at: '2026-12-07T00:10:00Z',
      },
    ]);
  });

  it('7 日より前のファイルは読まず、壊れた行と知らない種類は捨てる', () => {
    const h = home();
    h.appendJsonl(
      'logs/2026-11-29.jsonl',
      rec('me/app#1', 'info', '古い', '2026-11-29T00:00:00Z'),
    );
    h.appendJsonl(
      'logs/2026-12-01.jsonl',
      rec('me/app#1', 'info', '7 日前', '2026-12-01T00:00:00Z'),
    );
    h.appendJsonl(
      'logs/2026-12-07.jsonl',
      rec('me/app#1', 'weird', '知らない種類', '2026-12-07T00:00:00Z'),
    );
    fs.appendFileSync(h.file('logs/2026-12-07.jsonl'), '{壊れた行\n');
    expect(readRunLog(h, 'me/app#1', NOW).map((e) => e.text)).toEqual([
      '7 日前',
    ]);
  });

  it('多いときは最後の 500 件', () => {
    const h = home();
    for (let i = 0; i < 520; i++)
      h.appendJsonl(
        'logs/2026-12-07.jsonl',
        rec('me/app#1', 'tool', `t${i}`, '2026-12-07T00:00:00Z'),
      );
    const r = readRunLog(h, 'me/app#1', NOW);
    expect(r).toHaveLength(500);
    expect(r[0]?.text).toBe('t20');
    expect(r.at(-1)?.text).toBe('t519');
  });

  it('ログが無ければ空', () => {
    expect(readRunLog(home(), 'me/app#1', NOW)).toEqual([]);
  });
});
