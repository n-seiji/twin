import { describe, expect, it } from 'vitest';
import { reconcileReviewGroups } from '../src/core/review-groups';
import type { DiffFile, ReviewGroup } from '../src/shared/ticket-diff';
import {
  AGENT_SUMMARY_LABEL,
  AGENT_TITLE_NOTE,
  OTHER_SUMMARY,
  OTHER_TITLE,
  groupSummary,
  groupTitle,
  isProgramGroup,
} from '../src/renderer/review-labels';

const g = (title: string, summary: string, files = ['a.ts']): ReviewGroup => ({
  title,
  summary,
  files,
});

const file = (path: string): DiffFile => ({
  oldPath: path,
  newPath: path,
  path,
  status: 'modified',
  binary: false,
  added: 1,
  removed: 0,
  hunks: [],
  truncated: false,
});

describe('受け皿の文面は、core が作るものと同じ', () => {
  it('どのグループにも入らないファイルは、固定の題と要約の 1 グループになる', () => {
    const [other] = reconcileReviewGroups([], [file('a.ts')]);
    expect(other).toMatchObject({ title: OTHER_TITLE, summary: OTHER_SUMMARY });
  });
});

describe('プログラムの受け皿と、分身が書いたまとまり', () => {
  const agent = g('保存の直し', '再起動で消える問題を直しました');
  const program = g(OTHER_TITLE, OTHER_SUMMARY, ['b.ts']);

  it('最後の、固定の文面のまとまりだけが受け皿', () => {
    expect(isProgramGroup([agent, program], 1)).toBe(true);
    expect(isProgramGroup([agent, program], 0)).toBe(false);
    expect(isProgramGroup([program], 0)).toBe(true);
  });

  it('受け皿の要約は固定の文だけ（出どころの名前を付けない）。分身の要約には「分身のレビューの要約」を付ける', () => {
    expect(groupSummary([agent, program], 1)).toEqual({
      label: undefined,
      text: OTHER_SUMMARY,
    });
    expect(groupSummary([agent, program], 0)).toEqual({
      label: AGENT_SUMMARY_LABEL,
      text: agent.summary,
    });
  });

  it('分身が「そのほか」と題を付けたまとまりは、受け皿にしない。固定の文を出さず、題に分身が付けたと添える', () => {
    const lookalike = g(OTHER_TITLE, 'ここは別の話です', ['c.ts']);
    expect(isProgramGroup([lookalike, program], 0)).toBe(false);
    expect(groupSummary([lookalike, program], 0).label).toBe(
      AGENT_SUMMARY_LABEL,
    );
    expect(groupTitle([lookalike, program], 0)).toBe(
      `${OTHER_TITLE}${AGENT_TITLE_NOTE}`,
    );
    expect(groupTitle([lookalike, program], 1)).toBe(OTHER_TITLE);
  });

  it('同じ題と要約を、受け皿より前に書かれても、受け皿は最後の 1 つだけ', () => {
    const twin = g(OTHER_TITLE, OTHER_SUMMARY, ['c.ts']);
    expect(isProgramGroup([twin, program], 0)).toBe(false);
    expect(isProgramGroup([twin, program], 1)).toBe(true);
    expect(groupSummary([twin, program], 0).label).toBe(AGENT_SUMMARY_LABEL);
  });

  it('分身が受け皿と同じ要約を、受け皿でない題に書いても、固定の文として出さない', () => {
    const fake = g('保存の直し', OTHER_SUMMARY);
    expect(groupSummary([fake, agent], 0).label).toBe(AGENT_SUMMARY_LABEL);
  });
});
