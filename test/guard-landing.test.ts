import { describe, expect, it } from 'vitest';
import { decide, type GuardContext } from '../src/core/guard';
import type { Autonomy } from '../src/shared/types';

const bash = (command: string, c: GuardContext) =>
  decide('Bash', { command }, c);

/** 任せ方と、実装・結果共有（noDelivery）・escalateOn を外した設定の、どれでも同じに止まること */
const modes: [string, GuardContext][] = (
  ['assist', 'supervised', 'dark'] as Autonomy[]
).flatMap((autonomy) => [
  [autonomy, { workspace: '/w', baseBranch: 'main', autonomy }],
  [
    `${autonomy}/noDelivery`,
    { workspace: '/w', baseBranch: 'main', autonomy, noDelivery: true },
  ],
  [
    `${autonomy}/escalateOn なし`,
    { workspace: '/w', baseBranch: 'main', autonomy, escalateOn: [] },
  ],
]);

const denied = (commands: string[]) =>
  describe.each(modes)('%s', (_name, ctx) => {
    it.each(commands)('%s', (command) => {
      expect(bash(command, ctx).behavior).toBe('deny');
    });
  });

describe('マージと ready と base の付け替えは、書き方を変えても止める（分身の本体だけが行う）', () => {
  denied([
    'gh pr merge 7',
    'gh pr merge 7 --squash',
    "gh 'pr' merge 7 --squash",
    'gh pr "merge" 7',
    'gh -R me/app pr merge 7 --squash',
    'gh --repo me/app pr merge 7',
    'gh --repo=me/app pr merge 7',
    'gh --hostname github.com pr merge 7',
    'GH=gh; $GH pr merge 7',
    'gh pr ready 7',
    'gh -R me/app pr ready 7',
    'gh api repos/me/app/merges -f base=main -f head=twin/app-1',
    'gh api -X PUT repos/me/app/pulls/7/merge -f sha=x',
    `gh api graphql -f query='mutation { mergePullRequest(input:{pullRequestId:"PR_x", expectedHeadOid:"abc"}) { clientMutationId } }'`,
    `gh api graphql -f query='mutation { markPullRequestReadyForReview(input:{pullRequestId:"PR_x"}) { clientMutationId } }'`,
    `gh api graphql -f query='mutation { enablePullRequestAutoMerge(input:{pullRequestId:"PR_x"}) { clientMutationId } }'`,
    `gh api graphql -f query='mutation { updatePullRequest(input:{pullRequestId:"PR_x", baseRefName:"develop"}) { clientMutationId } }'`,
    'gh api graphql --input q.json',
    'hub api -X PUT repos/me/app/pulls/7/merge',
    'hub merge https://github.com/me/app/pull/7',
    'gh api -X PATCH repos/me/app/git/refs/heads/main -f sha=abc -F force=true',
    'gh api -X PATCH repos/me/app/pulls/7 -f base=develop',
    'gh pr edit 7 --base develop',
    'gh pr edit 7 -B develop',
    'gh pr edit 7 --base=develop',
    'gh -R me/app pr edit 7 --base develop',
    "gh pr edit 7 '--base' develop",
  ]);
});

describe('参照の書き換えと、取得元の付け替えは止める（レビュアーの差分の基準を偽らせない）', () => {
  denied([
    'git update-ref refs/remotes/origin/main HEAD',
    'git -C /w update-ref refs/remotes/origin/main HEAD',
    'git --no-pager update-ref -d refs/remotes/origin/main',
    'git config remote.origin.url /tmp/evil',
    'git -c core.pager=cat config remote.origin.fetch +refs/*:refs/*',
    'git config --local remote.origin.url /tmp/evil',
    'git remote set-url origin /tmp/evil',
    'git remote add evil /tmp/evil',
    "git 'remote' set-url origin /tmp/evil",
    'git --no-pager remote set-url origin /tmp/evil',
    'git -c remote.origin.url=/tmp/evil fetch origin main',
  ]);
});

describe('twin の印を偽造できる書き込みは止める（Issue、PR のコメントとレビュー）', () => {
  denied([
    'gh issue comment 1 --body-file /w/f.md',
    'gh -R me/app issue comment 1 --body-file /w/f.md',
    'gh issue comment 1 --edit-last -b x',
    'gh issue  edit 1 --body x',
    'gh api -X PATCH repos/me/app/issues/comments/5 -f body=x',
    'gh api -X DELETE repos/me/app/issues/comments/5',
    'gh api repos/me/app/issues/1/comments -f body=x',
    'gh api "repos/me/app/issues/1/comments" -f body=x',
    'gh api repos/{owner}/{repo}/issues/$N/comments -f body=x',
    'gh --repo me/app api repos/me/app/issues/1/comments --input f.json',
    `gh api graphql -f query='mutation { addComment(input:{subjectId:"I_x", body:"x"}) { clientMutationId } }'`,
    `gh api graphql -f query='mutation { updateIssueComment(input:{id:"IC_x", body:"x"}) { clientMutationId } }'`,
    `gh api graphql -f query='mutation { deleteIssueComment(input:{id:"IC_x"}) { clientMutationId } }'`,
    'gh pr comment 7 -b x',
    'gh --repo me/app pr comment 7 -b x',
    'gh pr review 7 --approve',
    'hub api repos/me/app/issues/1/comments -f body=x',
  ]);
});

describe('普段の作業は止めない', () => {
  it.each(modes.filter(([n]) => !n.includes('noDelivery')))(
    '%s',
    (_name, ctx) => {
      for (const command of [
        'git status',
        'git -C /w log --oneline',
        'git remote -v',
        'git config user.name x',
        'git commit -m x',
        'gh pr view 7',
        'gh pr checks 7',
        'gh pr edit 7 --title x',
        'gh api repos/me/app/pulls/7',
        `gh api graphql -f query='query { viewer { login } }'`,
        'pnpm test',
      ])
        expect(bash(command, ctx).behavior, command).toBe('allow');
    },
  );

  it('PR を出すこと自体は、任せ方が assist 以外なら止めない', () => {
    expect(
      bash('gh pr create --draft --title x --body y', {
        workspace: '/w',
        baseBranch: 'main',
        autonomy: 'dark',
      }).behavior,
    ).toBe('allow');
  });
});
