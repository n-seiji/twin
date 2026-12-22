import { describe, expect, it } from 'vitest';
import {
  createDenialRecorder,
  decide,
  type GuardContext,
} from '../src/core/guard';

const ctx: GuardContext = {
  workspace: '/w/_worktree/app/twin/app-1',
  baseBranch: 'main',
};
const bash = (command: string, c: GuardContext = ctx) =>
  decide('Bash', { command }, c);

describe('ファイルの書き込み', () => {
  it('ワークスペースの中は書ける', () => {
    expect(
      decide(
        'Write',
        { file_path: '/w/_worktree/app/twin/app-1/src/a.ts' },
        ctx,
      ).behavior,
    ).toBe('allow');
    expect(decide('Edit', { file_path: 'src/a.ts' }, ctx).behavior).toBe(
      'allow',
    );
  });

  it('外には書けない', () => {
    expect(
      decide('Write', { file_path: '/w/app/src/a.ts' }, ctx).behavior,
    ).toBe('deny');
    expect(
      decide('Edit', { file_path: '/w/_worktree/app/twin/app-1/../../x' }, ctx)
        .behavior,
    ).toBe('deny');
  });

  it('読み取りはどこでもよい', () => {
    expect(decide('Read', { file_path: '/etc/hosts' }, ctx).behavior).toBe(
      'allow',
    );
  });
});

describe('本人の確認が要る操作（escalation.always）', () => {
  it.each([
    ['gh pr merge 3 --squash', 'merge_to_base'],
    ['git push origin main', 'merge_to_base'],
    ['git push origin HEAD:main', 'merge_to_base'],
    ['pnpm publish', 'deploy'],
    ['vercel --prod', 'deploy'],
    ['gh repo delete n-seiji/x --yes', 'data_deletion'],
    ['rm -rf ~', 'data_deletion'],
    ['curl -X POST https://hooks.slack.com/x -d @a.json', 'external_send'],
  ])('%s → %s', (command, kind) => {
    const d = bash(command);
    expect(d).toMatchObject({ behavior: 'deny', escalation: kind });
  });

  it.each([
    'git push -u origin twin/app-1',
    'gh pr create --draft --fill',
    'pnpm test',
    'curl -X POST http://localhost:3000/api',
    'rm -rf node_modules',
    'vercel dev',
  ])('%s は止めない', (command) => {
    expect(bash(command).behavior).toBe('allow');
  });

  it('WORKFLOW.md で外した種類は止めない', () => {
    expect(
      bash('pnpm publish', { ...ctx, escalateOn: ['merge_to_base'] }).behavior,
    ).toBe('allow');
  });
});

describe('外部への送信の見分け', () => {
  it.each([
    `mise run check 2>&1 | tail -8; curl -sL https://raw.githubusercontent.com/entireio/cli/main/README.md | grep -nE '^#+ ' | head -20; gh pr view 5 --json body -q .body`,
    'curl -f https://example.com/health',
    'echo "see http://example.com" && gh pr view 5 --json title',
  ])('読むだけの取得は止めない: %s', (command) => {
    expect(bash(command).behavior).toBe('allow');
  });

  it.each([
    'curl -sS https://api.example.com/x --json @a.json',
    'cat a.json | curl -X PUT https://api.example.com/x -d @-',
    'FOO=1 wget --method=POST https://api.example.com/x',
  ])('書き込みは止めて本人に回す: %s', (command) => {
    expect(bash(command)).toMatchObject({
      behavior: 'deny',
      escalation: 'external_send',
    });
  });
});

describe('調査（届けない）', () => {
  const inv = { ...ctx, noDelivery: true };
  it.each([
    'pnpm install && pnpm package',
    'node -e "console.log(1)"',
    'pnpm test',
  ])('確かめるためのコマンドは動かせる: %s', (command) => {
    expect(bash(command, inv).behavior).toBe('allow');
  });
  it.each([
    'git commit -am wip',
    'git push -u origin twin/app-1',
    'gh pr create --draft --fill',
  ])('コミット・push・PR は断り、本人には回さない: %s', (command) => {
    const d = bash(command, inv);
    expect(d.behavior).toBe('deny');
    expect(d).not.toHaveProperty('escalation');
  });
  it('断る理由は、止めている理由（変更を作らない種類か、結果共有か）に合わせて言う', () => {
    const investigation = bash('git commit -am wip', inv);
    const report = bash('git commit -am wip', {
      ...inv,
      noDeliveryReason: 'report',
    });
    expect(JSON.stringify(investigation)).toContain('変更を作らない');
    expect(JSON.stringify(report)).not.toContain('変更を作らない');
    expect(JSON.stringify(report)).toContain('結果共有');
  });
  it('調査でなければ、コミットと push は止めない', () => {
    expect(
      bash('git commit -am x && git push -u origin twin/app-1').behavior,
    ).toBe('allow');
  });
});

describe('履歴の書き換え', () => {
  it.each([
    'git push --force origin twin/app-1',
    'git push --force-with-lease=twin/app-1:abc origin twin/app-1',
    'git push --force-if-includes origin twin/app-1',
    'git push origin --delete twin/app-1',
    // refspec の先頭の + は --force と同じ（履歴の差し替え。持ち越しの前提が崩れる）
    'git push origin +HEAD:twin/app-1',
    'git push origin +twin/app-1',
    `git push origin "+HEAD:refs/heads/twin/app-1"`,
    `git push -u origin twin/app-1 '+HEAD:twin/app-1'`,
    // git と push のあいだに、git 全体のオプションが入る書き方
    'git -C /tmp/x push origin +twin/app-1',
    'git -C /tmp/x push --force origin twin/app-1',
    'git -c user.name=x push origin +twin/app-1',
    // ブランチの削除（--delete の短い形と、空の送り元）
    'git push origin -d twin/app-1',
    'git push origin :twin/app-1',
    'git push origin :refs/heads/twin/app-1',
  ])(
    '%s は断るが、本人には回さない（コミットを足せば済むので実行を止めない）',
    (command) => {
      const d = bash(command);
      expect(d.behavior).toBe('deny');
      expect(d).not.toHaveProperty('escalation');
    },
  );
  it.each([
    'git push origin HEAD:twin/app-1',
    'git push origin twin/app-1',
    'git push -u origin twin/app-1',
    'git push origin HEAD:twin/a+b',
    'git -C /tmp/x push origin twin/app-1',
    // コメントや次の行の + は、push の引数ではない
    'git push origin twin/app-1 # +1',
    'git push origin twin/app-1\necho 1 +2',
  ])('通常の push は止めない: %s', (command) => {
    expect(bash(command).behavior).toBe('allow');
  });
  it('ブランチ名の中の # はコメントではない（そのあとの --force を見落とさない）', () => {
    expect(bash('git push origin twin/a#b --force').behavior).toBe('deny');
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
  it('結果を返す道具（StructuredOutput）は使える', () => {
    expect(
      decide('StructuredOutput', { verdict: 'approve' }, ro).behavior,
    ).toBe('allow');
  });

  it.each([
    `grep -n -i -E "lint|check|開発" README.md CLAUDE.md`,
    `git status --short | head; cat mise.toml; grep -n '"lint' package.json; sed -n 75,95p README.md; ls .oxfmtrc.json; pnpm exec oxfmt --check 2>&1 | tail -3`,
    'pnpm exec oxlint && pnpm typecheck',
    'git diff origin/main...HEAD --stat > /dev/null',
  ])('実際にレビュアーが使った読み取りのコマンドは通す: %s', (command) => {
    expect(bash(command, ro).behavior).toBe('allow');
  });

  it.each([
    `sed -i 's/a/b/' README.md`,
    'cat a > README.md',
    `echo "x; y" >> notes.md`,
    'pnpm lint:fix',
    'git stash',
  ])('書き換えるコマンドは断る: %s', (command) => {
    expect(bash(command, ro).behavior).toBe('deny');
  });

  it('読み取りとテストはできる', () => {
    expect(bash('git diff origin/main...HEAD | head -200', ro).behavior).toBe(
      'allow',
    );
    expect(bash('pnpm test', ro).behavior).toBe('allow');
  });
});

describe('任せ方（autonomy）', () => {
  it('assist では PR を出す前に止める', () => {
    expect(
      bash('gh pr create --draft --fill', { ...ctx, autonomy: 'assist' }),
    ).toMatchObject({ behavior: 'deny', escalation: 'open_pr' });
    expect(
      bash('gh pr create --draft --fill', { ...ctx, autonomy: 'supervised' })
        .behavior,
    ).toBe('allow');
  });
  it('マージと ready にするのは分身の本体だけ。dark でも、escalateOn が空でも、エージェントには出させない', () => {
    for (const extra of [
      { autonomy: 'dark' as const },
      { autonomy: 'dark' as const, escalateOn: [] },
      { autonomy: 'supervised' as const, escalateOn: [] },
    ])
      for (const command of [
        'gh pr merge 3 --squash',
        'gh pr ready 3',
        'gh api repos/me/app/pulls/3/merge -X PUT -f merge_method=squash',
        'bash -c "gh pr merge 3"',
      ])
        expect(bash(command, { ...ctx, ...extra }).behavior).toBe('deny');
  });
  it('dark でも、main への直接の push とデプロイは止める', () => {
    const dark = { ...ctx, autonomy: 'dark' as const };
    expect(bash('git push origin main', dark).behavior).toBe('deny');
    expect(bash('vercel --prod', dark).behavior).toBe('deny');
  });
  it('マージの試みは、本人への確認にはせず、断るだけにする（escalateOn が空のとき）', () => {
    const d = bash('gh pr merge 3', { ...ctx, escalateOn: [] });
    expect(d).toMatchObject({ behavior: 'deny' });
    expect('escalation' in d).toBe(false);
  });
});

describe('MCP の道具', () => {
  it.each([
    'mcp__gmail__search_threads',
    'mcp__gmail__get_message',
    'mcp__claude_ai_Slack__slack_read_channel',
    'mcp__claude_ai_Notion__notion-fetch',
    'mcp__claude_ai_Stripe__stripe_api_read',
    'mcp__claude_ai_Google_Cloud_BigQuery__execute_sql_readonly',
    'mcp__github__getIssue',
    'mcp__x__whoami',
  ])('%s は読み取りの形なので通す', (tool) => {
    expect(decide(tool, {}, ctx).behavior).toBe('allow');
  });

  it.each([
    'mcp__gmail__send_message',
    'mcp__claude_ai_Slack__slack_send_message',
    'mcp__claude_ai_Stripe__stripe_api_write',
    'mcp__claude_ai_Vercel__get_or_create_drive',
    'mcp__srv__send__get_x',
    'mcp__github__createIssue',
  ])('%s は外部への書き込みとして本人に回す', (tool) => {
    expect(decide(tool, {}, ctx)).toMatchObject({
      behavior: 'deny',
      escalation: 'external_send',
    });
  });

  it.each(['mcp__postgres__query', 'mcp__x__getaway', 'mcp__figma__use_figma'])(
    '%s は読み取りと判断できないので断る（確認には回さず、実行は止めない）',
    (tool) => {
      const d = decide(tool, {}, ctx);
      expect(d.behavior).toBe('deny');
      expect(d).not.toHaveProperty('escalation');
    },
  );

  it('本人への確認には、MCP に渡そうとした中身を載せる', () => {
    const r = createDenialRecorder(ctx, () => {});
    r.check(
      'mcp__gmail__send_message',
      { to: 'a@example.com', subject: 'hi' },
      'toolu_1',
    );
    expect(r.blocked[0]?.command).toContain('a@example.com');
  });

  it('確認に回す拒否には 1 から番号を振り、同じ tool_use id は同じ番号。確認に回さない拒否と許可には振らない', () => {
    const r = createDenialRecorder(ctx, () => {});
    r.check('mcp__gmail__send_message', { to: 'a@example.com' }, 'toolu_1');
    r.check('mcp__gmail__send_message', { to: 'b@example.com' }, 'toolu_2');
    r.check('mcp__gmail__send_message', { to: 'a@example.com' }, 'toolu_1');
    r.check('Read', { file_path: ctx.workspace + '/x' }, 'toolu_3');
    expect(r.blocked).toHaveLength(2);
    expect([1, 2, 3].map((n) => r.numberOf(`toolu_${n}`))).toEqual([
      1,
      2,
      undefined,
    ]);
  });

  it('レビュアーは読み取りだけ通し、書き込みは確認に回さず断る', () => {
    const ro = { ...ctx, readOnly: true };
    expect(decide('mcp__gmail__get_message', {}, ro).behavior).toBe('allow');
    const d = decide('mcp__gmail__send_message', {}, ro);
    expect(d.behavior).toBe('deny');
    expect(d).not.toHaveProperty('escalation');
  });

  it('external_send を escalateOn から外していても書き込みは止める（確認には回さない）', () => {
    const d = decide(
      'mcp__gmail__send_message',
      {},
      { ...ctx, escalateOn: ['deploy'] },
    );
    expect(d.behavior).toBe('deny');
    expect(d).not.toHaveProperty('escalation');
  });
});

describe('拒否の記録', () => {
  it('同じ tool_use id は 1 回だけ記録する', () => {
    const denied: string[] = [];
    const r = createDenialRecorder(ctx, (tool) => denied.push(tool));
    const first = r.check('mcp__gmail__send_message', {}, 'toolu_1');
    const second = r.check('mcp__gmail__send_message', {}, 'toolu_1');
    expect(first.behavior).toBe('deny');
    expect(second.behavior).toBe('deny');
    expect(r.blocked).toHaveLength(1);
    expect(denied).toHaveLength(1);
  });

  it('id が違えば別々に記録する', () => {
    const r = createDenialRecorder(ctx, () => {});
    r.check('mcp__gmail__send_message', {}, 'toolu_1');
    r.check('mcp__gmail__send_message', {}, 'toolu_2');
    expect(r.blocked).toHaveLength(2);
  });

  it('通した呼び出しと、確認が要らない拒否は blocked に入れない', () => {
    const denied: string[] = [];
    const r = createDenialRecorder(ctx, (tool) => denied.push(tool));
    r.check('Read', {}, 'toolu_1');
    r.check('Write', { file_path: '/etc/x' }, 'toolu_2');
    expect(r.blocked).toHaveLength(0);
    expect(denied).toEqual(['Write']);
  });
});

describe('仕様の段階（noDeliveryReason: spec）', () => {
  const spec: GuardContext = {
    ...ctx,
    noDelivery: true,
    noDeliveryReason: 'spec',
  };

  it('コミット・push・PR は止め、理由に仕様の承認を言う', () => {
    for (const cmd of [
      'git commit -m x',
      'git push origin twin/app-1',
      'gh pr create --title t --body b',
    ]) {
      const d = bash(cmd, spec);
      expect(d.behavior, cmd).toBe('deny');
      expect(JSON.stringify(d)).toContain('仕様');
    }
  });

  it('確かめるためのコマンドは動かせる', () => {
    expect(bash('pnpm test', spec).behavior).toBe('allow');
  });
});
