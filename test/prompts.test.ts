import { describe, expect, it } from 'vitest';
import { stagePrompt, systemAppend } from '../src/core/prompts';
import type { Autonomy, Ticket } from '../src/shared/types';

const ticket: Ticket = {
  id: 'me/app#1',
  repo: 'me/app',
  number: 1,
  title: 't',
  body: '',
  url: 'u',
  state: 'open',
  labels: [],
  stage: 'implementation',
  needsHuman: false,
  updatedAt: '2026-12-01T00:00:00Z',
};
const prompt = (autonomy: Autonomy) =>
  stagePrompt({
    ticket,
    stage: 'implementation',
    comments: [],
    workspace: '/w',
    branch: 'b',
    baseBranch: 'main',
    autonomy,
    repoInstructions: '',
    notes: [],
  });

describe('systemAppend', () => {
  it('既定の作業ルールを含む', () => {
    const s = systemAppend('');
    for (const t of [
      '最小の変更',
      '別件として気づいたこと',
      '未確認',
      '原因のある場所',
      '元に戻せる',
      'コメントは最小限',
    ])
      expect(s).toContain(t);
  });
});

describe('PR の書き方', () => {
  it.each(['supervised', 'dark'] as const)(
    '%s: タイトルと本文の節を指定する',
    (autonomy) => {
      const p = prompt(autonomy);
      expect(p).toContain('type: 説明');
      const heads = [
        '## 理由',
        '## 何を変えたか',
        '## スコープ（やらなかったこと）',
        '## トレードオフ',
        '## 確認したこと',
      ];
      const at = heads.map((h) => p.indexOf(h));
      expect(at.every((i) => i >= 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
      expect(p).toContain('40 行');
      expect(p).toContain('Closes #1');
    },
  );

  it('supervised は draft のまま', () => {
    expect(prompt('supervised')).toContain('--draft');
    expect(prompt('dark')).not.toContain('--draft');
  });
});
