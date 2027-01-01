import { describe, expect, it } from 'vitest';
import { activeAuthMode, readinessProblem } from '../src/renderer/readiness';
import type { CheckResult, Overview } from '../src/shared/types';

const overview = (over: Partial<Overview> = {}): Overview => ({
  config: { repos: ['me/app'] } as Overview['config'],
  home: '/h',
  spentThisMonthUsd: 0,
  viewer: 'me',
  ...over,
});
const tools = (status: CheckResult['status'], summary = ''): CheckResult => ({
  id: 'tools',
  title: 't',
  status,
  summary,
});

describe('readinessProblem', () => {
  it('問題が無ければ undefined', () => {
    expect(readinessProblem([tools('ok')], overview())).toBeUndefined();
    expect(readinessProblem([tools('warn')], overview())).toBeUndefined();
  });

  it('必要なツールが無いときは、見つからないものを挙げる', () => {
    expect(
      readinessProblem(
        [
          tools(
            'fail',
            '見つからない: gh, git（mise install で入れてください）',
          ),
        ],
        overview(),
      ),
    ).toContain('gh, git');
  });

  it('リポジトリが無い、gh にログインしていないときも 1 文で伝える', () => {
    expect(
      readinessProblem(
        [tools('ok')],
        overview({ config: { repos: [] } as unknown as Overview['config'] }),
      ),
    ).toContain('リポジトリ');
    expect(
      readinessProblem([tools('ok')], overview({ viewer: undefined })),
    ).toContain('gh');
  });

  it('設定を読めないときは追加を求めず、空のときだけ追加先を示す', () => {
    expect(readinessProblem([], null)).toContain('設定を確認できませんでした');
    expect(
      readinessProblem(
        [],
        overview({ config: { repos: [] } as unknown as Overview['config'] }),
      ),
    ).toContain('「手順と任せ方」の「扱うリポジトリ」');
  });

  it('認証が必要なときだけログインを促し、確認できないときは再読み込みを案内する', () => {
    expect(
      readinessProblem(
        [],
        overview({ viewer: undefined, viewerError: 'login' }),
      ),
    ).toContain('gh auth login');
    const failed = readinessProblem(
      [],
      overview({ viewer: undefined, viewerError: 'unknown' }),
    );
    expect(failed).toContain('確認できませんでした');
    expect(failed).not.toContain('gh auth login');
    expect(failed).toContain('GitHub から読み直す');
  });

  it('確認がまだ返っていなくても、リポジトリと gh は見る。Entire の注意だけでは出さない', () => {
    expect(readinessProblem([], overview({ viewer: undefined }))).toContain(
      'gh',
    );
    expect(
      readinessProblem(
        [{ id: 'entire', title: 'e', status: 'warn', summary: 'x' }],
        overview(),
      ),
    ).toBeUndefined();
  });

  it('複数あっても 1 文（最初の問題だけ）', () => {
    const msg = readinessProblem(
      [tools('fail', '見つからない: gh')],
      overview({
        viewer: undefined,
        config: { repos: [] } as unknown as Overview['config'],
      }),
    )!;
    expect(msg.split('。').filter(Boolean)).toHaveLength(1);
  });
});

describe('ログイン画面の「使用中」', () => {
  it('サブスクリプションはログイン済みのときだけ使える', () => {
    expect(activeAuthMode('subscription', false)).toBeUndefined();
    expect(activeAuthMode('subscription', true)).toBe('subscription');
  });

  it('API キーを選んだときは Claude のログイン状態に左右されない', () => {
    expect(activeAuthMode('apiKey', false)).toBe('apiKey');
    expect(activeAuthMode('apiKey', true)).toBe('apiKey');
  });
});
