import { describe, expect, it } from 'vitest';
import { renderedSaid } from '../src/renderer/summary-view';
import { TICKET_SUMMARY_MAX_CHARS } from '../src/shared/types';

describe('renderedSaid（分身の文を描く形）', () => {
  it('隠す文字は先に見える形にし、200 文字で切るのはその後。ゼロ幅の文字 300 個が広がらない', () => {
    const out = renderedSaid('​'.repeat(300));
    expect([...out]).toHaveLength(TICKET_SUMMARY_MAX_CHARS);
    expect(out.startsWith('\\u{200B}\\u{200B}')).toBe(true);
    expect(out.endsWith('…')).toBe(true);
    expect(out).not.toContain('​');
  });

  it('上限以内なら、日本語はそのまま、隠す文字だけ見える形にする（…は付けない）', () => {
    expect(renderedSaid('再起動の件です。‮')).toBe('再起動の件です。\\u{202E}');
    expect(renderedSaid('あ'.repeat(TICKET_SUMMARY_MAX_CHARS))).toBe(
      'あ'.repeat(TICKET_SUMMARY_MAX_CHARS),
    );
  });
});
