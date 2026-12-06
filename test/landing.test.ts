import { describe, expect, it } from 'vitest';
import {
  humanReviewFloor,
  matchesGlob,
  parseLandingReply,
  parseNumstat,
} from '../src/core/landing';
import { DEFAULT_WORKFLOW } from '../src/core/workflow';

const floor = (lines: number, files: number, paths: string[]) =>
  humanReviewFloor({ lines, files }, paths, DEFAULT_WORKFLOW);

describe('git diff --numstat の読み取り', () => {
  it('追加と削除の行数を足し、バイナリ（-）は 0 行として数え、パスを返す', () => {
    expect(
      parseNumstat('10\t2\tsrc/a.ts\n-\t-\timg/x.png\n3\t0\tREADME.md\n'),
    ).toEqual({
      stat: { lines: 15, files: 3 },
      paths: ['src/a.ts', 'img/x.png', 'README.md'],
    });
    expect(parseNumstat('')).toEqual({
      stat: { lines: 0, files: 0 },
      paths: [],
    });
  });
});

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
    expect(parseLandingReply('merge', 'マージする')).toBe('merge');
    expect(
      parseLandingReply('merge', '2. 直してほしい点を書く\nxを直して'),
    ).toBe('fix');
    expect(parseLandingReply('merge', '3. マージしないで終える')).toBe('close');
    expect(parseLandingReply('merge', 'マージしないで終える')).toBe('close');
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
