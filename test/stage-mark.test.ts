import { describe, expect, it } from 'vitest';
import { DEFAULT_ROUTES } from '../src/core/domain';
import { stageMarks } from '../src/renderer/stage-mark';
import type { RowState } from '../src/renderer/ticket-list';
import type { Stage, Ticket } from '../src/shared/types';

const t = (stage: Stage, over: Partial<Ticket> = {}): Ticket => ({
  id: 'me/app#1',
  repo: 'me/app',
  number: 1,
  title: 't',
  body: '',
  author: 'me',
  url: '',
  state: 'open',
  labels: [],
  stage,
  kind: 'feature',
  route: DEFAULT_ROUTES.feature,
  needsHuman: false,
  updatedAt: '2026-12-01T00:00:00Z',
  ...over,
});
const marks = (tk: Ticket, state: RowState) =>
  stageMarks(tk, state).map((m) => m.mark);

describe('stageMarks（チケットの面の段階の線）', () => {
  it('通った段階は済み、いまの段階は動いている印、これからの段階は中空', () => {
    expect(marks(t('implementation'), 'running')).toEqual([
      'passed',
      'passed',
      'passed',
      'passed',
      'working',
      'todo',
      'todo',
      'todo',
    ]);
  });

  it('動いてもいないし本人も待っていないいまの段階は、止まっている印（動いている印にしない）', () => {
    const m = stageMarks(t('review'), 'paused');
    expect(m.find((x) => x.stage === 'review')!.mark).toBe('paused');
    expect(
      stageMarks(t('review'), 'queued').find((x) => x.stage === 'review')!.mark,
    ).toBe('paused');
  });

  it('あなたの番は、いまの段階に判断の印を付ける', () => {
    expect(
      stageMarks(t('review', { needsHuman: true }), 'owner').find(
        (x) => x.stage === 'review',
      )!.mark,
    ).toBe('judgement');
  });

  it('完了したチケットは、手順のすべてが済み', () => {
    expect(marks(t('done'), 'finished')).toEqual(Array(8).fill('passed'));
  });

  it('完了前に閉じたものは、いまの段階までを済みにして、あとは中空のまま', () => {
    expect(marks(t('review', { state: 'closed' }), 'finished')).toEqual([
      'passed',
      'passed',
      'passed',
      'passed',
      'passed',
      'passed',
      'todo',
      'todo',
    ]);
  });

  it('手順に無い段階は出さない', () => {
    const bug = t('problem', { kind: 'bug', route: DEFAULT_ROUTES.bug });
    expect(stageMarks(bug, 'paused').map((m) => m.stage)).toEqual(
      DEFAULT_ROUTES.bug,
    );
  });

  it('いまの段階が手順に無いときも、その段階にいまの印を付け、前を済み、後を中空にする', () => {
    const m = stageMarks(
      t('solutions', {
        route: ['problem', 'implementation', 'review', 'report', 'done'],
      }),
      'paused',
    );
    expect(m.find((x) => x.stage === 'problem')!.mark).toBe('passed');
    expect(m.find((x) => x.stage === 'solutions')!.mark).toBe('paused');
    expect(m.find((x) => x.stage === 'implementation')!.mark).toBe('todo');
  });
});
