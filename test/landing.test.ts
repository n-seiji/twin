import { describe, expect, it } from 'vitest';
import {
  humanReviewFloor,
  landingAnswer,
  matchesGlob,
  mergeConsult,
  parseLandingReply,
} from '../src/core/landing';
import type { TicketComment } from '../src/shared/types';
import { DEFAULT_WORKFLOW } from '../src/core/workflow';

const floor = (lines: number, files: number, paths: string[]) =>
  humanReviewFloor({ lines, files }, paths, DEFAULT_WORKFLOW);

describe('パスの glob', () => {
  it.each([
    ['src/core/guard.ts', 'src/core/guard.ts', true],
    ['src/core/guard.tsx', 'src/core/guard.ts', false],
    ['a/b/my-secret.ts', '**/*secret*', true],
    ['secret.env', '**/*secret*', true],
    ['.github/workflows/ci.yml', '.github/**', true],
    ['x/.github/a.yml', '.github/**', false],
    ['deep/dir/yarn.lock', '**/*.lock', true],
    ['db/migrations/001.sql', '**/migrations/**', true],
    ['db/migrationsX/001.sql', '**/migrations/**', false],
    ['sub/package.json', 'package.json', false],
  ])('%s と %s → %s', (file, pattern, expected) => {
    expect(matchesGlob(file, pattern)).toBe(expected);
  });
});

describe('人が見る下限（レビュアーの判断とは別に、コードで決める）', () => {
  it('小さくて、触れてはいけないパスに当たらなければ、人は要らない', () => {
    expect(floor(120, 4, ['src/a.ts', 'docs/x.md'])).toEqual({
      needed: false,
      reasons: [],
    });
  });

  it('変更の行数が上限（200）を超えたら要る。ちょうどなら要らない', () => {
    expect(floor(201, 3, ['a.ts']).needed).toBe(true);
    expect(floor(201, 3, ['a.ts']).reasons[0]).toContain('201');
    expect(floor(200, 3, ['a.ts']).needed).toBe(false);
  });

  it('ファイル数が上限（10）を超えたら要る', () => {
    expect(floor(10, 11, ['a.ts']).needed).toBe(true);
    expect(floor(10, 10, ['a.ts']).needed).toBe(false);
  });

  it('既定の触れてはいけないパスに当たれば、小さくても要る。当たったパスを理由に書く', () => {
    for (const p of [
      'src/core/guard.ts',
      'x/api-secrets.ts',
      '.github/workflows/ci.yml',
      'pnpm-lock.yaml',
      'package.json',
      'WORKFLOW.md',
      'mise.toml',
      'db/migrations/2.sql',
      'a/b/c.lock',
    ]) {
      const r = floor(1, 1, ['README.md', p]);
      expect(r.needed, p).toBe(true);
      expect(r.reasons.join('')).toContain(p);
    }
  });

  it('人が見る決まりのパスは、レビューで挙がった分も含めて既定に入っている', () => {
    for (const p of [
      'src/core/landing.ts',
      'src/core/orchestrator.ts',
      'src/core/prompts.ts',
      'src/core/workflow.ts',
      'src/core/agent.ts',
      'CLAUDE.md',
      'AGENTS.md',
      '.claude/settings.json',
      'pnpm-workspace.yaml',
      'package-lock.json',
      'yarn.lock',
      'bun.lockb',
      'bun.lock',
      '.npmrc',
      'packages/a/package.json',
      '.env',
      '.env.production',
      'apps/web/.env.local',
      '.husky/pre-commit',
      'lefthook.yml',
      'src/api-secrets.ts',
    ]) {
      expect(floor(1, 1, [p]).needed, p).toBe(true);
    }
  });

  it('パスは大文字小文字を区別せずに当てる', () => {
    for (const p of [
      'Src/Core/Guard.ts',
      'claude.md',
      '.GitHub/workflows/ci.yml',
      'Package.JSON',
      'SRC/Secrets.ts',
      'db/Migrations/1.sql',
    ])
      expect(floor(1, 1, [p]).needed, p).toBe(true);
    expect(matchesGlob('SRC/A.TS', 'src/a.ts')).toBe(true);
  });

  it('WORKFLOW.md の merge の設定で上書きできる', () => {
    const wf = {
      merge: {
        ...DEFAULT_WORKFLOW.merge,
        max_lines: 10,
        sensitive_paths: ['infra/**'],
      },
    };
    expect(humanReviewFloor({ lines: 11, files: 1 }, ['a.ts'], wf).needed).toBe(
      true,
    );
    expect(
      humanReviewFloor({ lines: 1, files: 1 }, ['package.json'], wf).needed,
    ).toBe(false);
    expect(
      humanReviewFloor({ lines: 1, files: 1 }, ['infra/main.tf'], wf).needed,
    ).toBe(true);
  });
});

describe('本人の返答の読み取り', () => {
  it('マージの確認: 番号か選択肢の名前で決める。それ以外の文は、直してほしい', () => {
    expect(parseLandingReply('merge', '1')).toBe('merge');
    expect(parseLandingReply('merge', '1. マージする')).toBe('merge');
    expect(
      parseLandingReply('merge', '2. 直してほしい点を書く\nxを直して'),
    ).toBe('fix');
    expect(parseLandingReply('merge', '3. マージしないで終える')).toBe('close');
    expect(parseLandingReply('merge', 'ここの名前を変えて')).toBe('fix');
  });

  it('承認のあとにコミットが増えたとき: 1 は再レビュー、2 はそのまま確認', () => {
    expect(parseLandingReply('merge_head', '1. もう一度レビューさせる')).toBe(
      'review',
    );
    expect(parseLandingReply('merge_head', '2')).toBe('confirm');
    expect(parseLandingReply('merge_head', 'よく分からない')).toBe('review');
  });

  it('マージできない理由があるとき: 1 は直す、2 は終える', () => {
    expect(parseLandingReply('merge_blocked', '1')).toBe('fix');
    expect(parseLandingReply('merge_blocked', '2. マージしないで終える')).toBe(
      'close',
    );
  });
});

describe('本人の返答は厳密に読む（マージしないという返答を、マージと読まない）', () => {
  it.each(['1', ' 1 \n', '1. マージする', '1. マージする（推奨）\n'])(
    '「%s」だけがマージ',
    (text) => {
      expect(parseLandingReply('merge', text)).toBe('merge');
    },
  );

  it.each([
    '1 は不安なので、テストを足してから',
    'マージするのは来週まで待ってください',
    'マージする',
    '1.マージする',
    '1. マージするのは待って',
    'すみません、やっぱりマージしないでください。3 で',
    '3は嫌、1は不安、2で',
    '10',
  ])('「%s」はマージと読まない（直してほしい点にする）', (text) => {
    expect(parseLandingReply('merge', text)).toBe('fix');
  });

  it('マージの選択肢に補足が続いていたら、マージせず、補足を直してほしい点にする', () => {
    expect(
      parseLandingReply('merge', '1. マージする\n念のためテストを足して'),
    ).toBe('fix');
    expect(parseLandingReply('merge', '1\n```\nlog\n```')).toBe('fix');
  });

  it('マージの前の確認とやり直しの確認も、同じく番号か「番号. 名前」だけを読む', () => {
    expect(parseLandingReply('merge_head', '2. そのまま確認する')).toBe(
      'confirm',
    );
    expect(parseLandingReply('merge_head', '2 そのまま確認は不安')).toBe(
      'review',
    );
    expect(parseLandingReply('merge_head', 'そのまま確認する')).toBe('review');
    expect(parseLandingReply('merge_blocked', '2 は待って')).toBe('fix');
    expect(parseLandingReply('merge_blocked', 'マージしないで終える')).toBe(
      'fix',
    );
    expect(parseLandingReply('merge_blocked', '2. マージしないで終える')).toBe(
      'close',
    );
  });
});

describe('landingAnswer は最後の返答だけを読む', () => {
  const c = (
    id: number,
    body: string,
    marker?: { kind: string; attrs: Record<string, string> },
  ): TicketComment => ({
    id,
    author: 'me',
    body,
    url: '',
    createdAt: `2026-12-01T00:00:0${id}Z`,
    byTwin: Boolean(marker),
    marker,
    thumbsUp: 0,
    thumbsDown: 0,
  });
  const ask = c(1, 'ask', {
    kind: 'escalation',
    attrs: { reason: 'merge', head: 'abc' },
  });

  it('先の「マージする」の後に撤回があれば、撤回を読む', () => {
    const r = landingAnswer(
      [
        ask,
        c(2, '1. マージする'),
        c(3, 'やっぱりマージしないでください。3 で'),
      ],
      'me',
      {
        ticket: 'me/app#1',
        consultations: [
          { ticket: 'me/app#1', commentId: 1, reason: 'merge', head: 'abc' },
        ],
        answers: [],
      },
    );
    expect(r?.text).toBe('やっぱりマージしないでください。3 で');
    expect(parseLandingReply('merge', r?.text ?? '')).toBe('fix');
  });
});

describe('mergeConsult: 背景と見てほしいもので同じ理由を繰り返さない', () => {
  const run = (over: {
    reviewerNeeds: boolean;
    floorReasons: string[];
    soft: string[];
  }) => {
    const r = mergeConsult({
      repo: 'me/app',
      pr: { number: 7 },
      approved: 'abc',
      review: undefined,
      sure: false,
      verify: undefined,
      ...over,
    });
    if (r.kind !== 'consult') throw new Error('consult ではない');
    return r.escalation;
  };

  it('背景に書いた先頭の理由は、見てほしいものに入れない', () => {
    const e = run({
      reviewerNeeds: false,
      floorReasons: ['変更が 201 行あります'],
      soft: ['CI が未確認です'],
    });
    expect(e.background).toContain('変更が 201 行あります');
    expect(e.look_at.map((l) => l.title)).toEqual(['CI が未確認です']);
  });

  it('背景の理由しか無いときは、PR を開く入口だけ残す', () => {
    const e = run({
      reviewerNeeds: false,
      floorReasons: ['変更が 201 行あります'],
      soft: [],
    });
    expect(e.look_at.map((l) => l.title)).toEqual(['PR #7 の変更']);
  });

  it('背景がレビュアーの理由なら、決まりと soft の理由は全部見てほしいものに出す', () => {
    const e = run({
      reviewerNeeds: true,
      floorReasons: ['変更が 201 行あります'],
      soft: ['CI が未確認です'],
    });
    expect(e.look_at.map((l) => l.title)).toEqual([
      '変更が 201 行あります',
      'CI が未確認です',
    ]);
  });
});
