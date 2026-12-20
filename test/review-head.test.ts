import { describe, expect, it } from 'vitest';
import type { TicketDiff } from '../src/shared/ticket-diff';
import type { Ticket } from '../src/shared/types';
import {
  metaText,
  titleText,
  type HeadState,
} from '../src/renderer/review-head';

const diff = (truncated: boolean): TicketDiff => ({
  base: 'main',
  branch: 'b',
  head: 'abcdef0123456789',
  groups: [],
  truncated,
  files: [
    {
      oldPath: 'a',
      newPath: 'a',
      path: 'a',
      status: 'modified',
      binary: false,
      added: 10,
      removed: 2,
      truncated: false,
      hunks: [],
    },
  ],
});

const state = (d: TicketDiff | undefined): HeadState => ({
  ticket: { repo: 'me/app', number: 1, title: 't' } as Ticket,
  pr: undefined,
  diff: d,
  loading: false,
  updated: undefined,
  checked: undefined,
});

describe('見出し', () => {
  it('+足した −消した と、ファイル数。省いた分があれば、どれも「以上」', () => {
    expect(metaText(state(diff(false)))).toBe(
      'me/app ・ +10 −2 ・ 1 ファイル ・ abcdef0',
    );
    expect(metaText(state(diff(true)))).toBe(
      'me/app ・ +10以上 −2以上 ・ 1 ファイル以上 ・ abcdef0',
    );
  });

  it('PR の題と、チケットの題は、隠す・並べ替える文字を見える形にする。区切りの全角の空白はそのまま', () => {
    const t = { title: 'x‮yz' };
    expect(titleText(t, { number: 51, title: 'a‮b' })).toBe(
      'PR #51　a\\u{202E}b',
    );
    expect(titleText(t, undefined)).toBe('変更　x\\u{202E}yz');
  });
});
