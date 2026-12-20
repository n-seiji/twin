import { describe, expect, it } from 'vitest';
import type { TicketDiff, TicketDiffResult } from '../src/shared/ticket-diff';
import { ERROR_TEXT, decideLoad } from '../src/renderer/review-load';

const diff = (head: string, title = 'A'): TicketDiff => ({
  base: 'main',
  branch: 'b',
  head,
  files: [],
  truncated: false,
  groups: [{ title, summary: '', files: ['a.ts'] }],
});
const ok = (d: TicketDiff): TicketDiffResult => ({ ok: true, diff: d });
const fail = (kind: 'git_failed' | 'git_too_old'): TicketDiffResult => ({
  ok: false,
  error: { kind, message: 'fatal:‮ stderr' },
});

describe('差分を読んだ結果の扱い', () => {
  it('初めて読めたら採る。先頭のコミットも分け方も同じなら、何もしない', () => {
    expect(decideLoad(undefined, ok(diff('h1')), true)).toEqual({
      kind: 'adopt',
      diff: diff('h1'),
    });
    expect(decideLoad(diff('h1'), ok(diff('h1')), true)).toEqual({
      kind: 'same',
    });
  });

  it('先頭のコミットが変わった、またはまとまりの分け方が変わったら、採り直す', () => {
    expect(decideLoad(diff('h1'), ok(diff('h2')), true).kind).toBe('adopt');
    expect(decideLoad(diff('h1'), ok(diff('h1', 'B')), true).kind).toBe(
      'adopt',
    );
  });

  it('背景の読み直しが失敗しても、見ているものは壊さない。見ていない（初めて、または本人が押した）ときは、失敗を言う', () => {
    expect(decideLoad(diff('h1'), fail('git_failed'), true)).toEqual({
      kind: 'keep',
    });
    expect(decideLoad(undefined, fail('git_failed'), true).kind).toBe('failed');
    expect(decideLoad(diff('h1'), fail('git_failed'), false).kind).toBe(
      'failed',
    );
  });

  it('git の失敗の文は、隠す文字を見える形にして添える。git が古いときは、何が悪いかと要る版だけを言う', () => {
    const r = decideLoad(undefined, fail('git_failed'), false);
    expect(r).toEqual({
      kind: 'failed',
      text: `${ERROR_TEXT.git_failed}（fatal:\\u{202E} stderr）`,
    });
    const old = decideLoad(undefined, fail('git_too_old'), false);
    expect(old).toEqual({ kind: 'failed', text: ERROR_TEXT.git_too_old });
    expect(ERROR_TEXT.git_too_old).toContain('git 2.40 以上が要ります');
    expect(ERROR_TEXT.git_too_old).not.toContain('入れ直し');
  });
});
