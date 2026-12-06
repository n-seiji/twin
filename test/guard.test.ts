import { describe, expect, it } from 'vitest';
import { decide, type GuardContext } from '../src/core/guard';

const ctx: GuardContext = { workspace: '/w/_worktree/app/twin/app-1', baseBranch: 'main' };
const bash = (command: string, c: GuardContext = ctx) => decide('Bash', { command }, c);

describe('ファイルの書き込み', () => {
  it('ワークスペースの中は書ける', () => {
    expect(decide('Write', { file_path: '/w/_worktree/app/twin/app-1/src/a.ts' }, ctx).behavior).toBe('allow');
    expect(decide('Edit', { file_path: 'src/a.ts' }, ctx).behavior).toBe('allow');
  });

  it('外には書けない', () => {
    expect(decide('Write', { file_path: '/w/app/src/a.ts' }, ctx).behavior).toBe('deny');
    expect(decide('Edit', { file_path: '/w/_worktree/app/twin/app-1/../../x' }, ctx).behavior).toBe('deny');
  });

  it('読み取りはどこでもよい', () => {
    expect(decide('Read', { file_path: '/etc/hosts' }, ctx).behavior).toBe('allow');
  });
});

describe('本人の確認が要る操作（escalation.always）', () => {
  it.each([
    ['gh pr merge 3 --squash', 'merge_to_base'],
    ['git push origin main', 'merge_to_base'],
    ['git push origin HEAD:main', 'merge_to_base'],
    ['git push --force origin twin/app-1', 'merge_to_base'],
    ['pnpm publish', 'deploy'],
    ['vercel --prod', 'deploy'],
    ['gh repo delete n-seiji/x --yes', 'data_deletion'],
    ['rm -rf ~', 'data_deletion'],
    ['curl -X POST https://hooks.slack.com/x -d @a.json', 'external_send'],
  ])('%s → %s', (command, kind) => {
    const d = bash(command);
    expect(d).toMatchObject({ behavior: 'deny', escalation: kind });
  });

  it.each(['git push -u origin twin/app-1', 'gh pr create --draft --fill', 'pnpm test', 'curl -X POST http://localhost:3000/api', 'rm -rf node_modules', 'vercel dev'])(
    '%s は止めない',
    (command) => {
      expect(bash(command).behavior).toBe('allow');
    },
  );

  it('WORKFLOW.md で外した種類は止めない', () => {
    expect(bash('pnpm publish', { ...ctx, escalateOn: ['merge_to_base'] }).behavior).toBe('allow');
  });
});

describe('Issue への書き込み', () => {
  it('エージェントには書かせない（記録を本体に一本化）', () => {
    const d = bash('gh issue comment 3 --body hi');
    expect(d.behavior).toBe('deny');
    expect(d).not.toHaveProperty('escalation');
  });
});

describe('レビュアー（読み取り専用）', () => {
  const ro = { ...ctx, readOnly: true };
  it('書き込みはできない', () => {
    expect(decide('Edit', { file_path: 'src/a.ts' }, ro).behavior).toBe('deny');
    expect(bash('git commit -am x', ro).behavior).toBe('deny');
  });
  it('読み取りとテストはできる', () => {
    expect(bash('git diff origin/main...HEAD | head -200', ro).behavior).toBe('allow');
    expect(bash('pnpm test', ro).behavior).toBe('allow');
  });
});

describe('任せ方（autonomy）', () => {
  it('assist では PR を出す前に止める', () => {
    expect(bash('gh pr create --draft --fill', { ...ctx, autonomy: 'assist' })).toMatchObject({ behavior: 'deny', escalation: 'open_pr' });
    expect(bash('gh pr create --draft --fill', { ...ctx, autonomy: 'supervised' }).behavior).toBe('allow');
  });
  it('dark ではマージを任せるが、main への直接の push とデプロイは止める', () => {
    const dark = { ...ctx, autonomy: 'dark' as const };
    expect(bash('gh pr merge 3 --squash', dark).behavior).toBe('allow');
    expect(bash('git push origin main', dark).behavior).toBe('deny');
    expect(bash('vercel --prod', dark).behavior).toBe('deny');
  });
});
