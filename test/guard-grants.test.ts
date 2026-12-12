import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ALL_ESCALATIONS,
  PERMITTABLE_KINDS,
  PERMIT_POLICY,
  createDenialRecorder,
  decide,
  isPermittable,
  judge,
  type BlockedOperation,
  type EscalationKind,
  type GuardContext,
} from '../src/core/guard';
import {
  GrantSession,
  armGrant,
  canonicalJson,
  createGrant,
  deniedCallsFor,
  expireGrants,
  readGrants,
  sha256Hex,
  type DenialRecord,
} from '../src/core/grants';
import { TwinHome } from '../src/core/home';
import { isGrantableCall } from '../src/core/self-contained';

let home: TwinHome;
let workspace: string;
let ctx: GuardContext;

beforeEach(() => {
  home = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-grant-')));
  home.ensure();
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-grant-ws-'));
  ctx = {
    workspace,
    baseBranch: 'main',
    twinHome: home.dir,
    autonomy: 'assist',
  };
});

const SEND = {
  command: '/usr/bin/curl -s -d report=ready https://hooks.example.com/notify',
  description: 'notify the hook',
};

const denied = (
  tool: string,
  input: Record<string, unknown>,
  c: GuardContext = ctx,
): BlockedOperation[] => {
  const r = createDenialRecorder(c, () => {});
  r.check(tool, input, 'denial-1');
  return r.blocked;
};

const record = (
  ops: BlockedOperation[],
  over: Partial<DenialRecord> = {},
): DenialRecord => ({
  ticket: 'me/app#1',
  commentId: 10,
  escalationId: 'e-me-app-1-1',
  stage: 'implementation',
  permitOption: 1,
  calls: deniedCallsFor(ops)!,
  at: '2026-12-01T00:00:00.000Z',
  ...over,
});

/** 本人が許可を答えたあとの状態（作って、答えの印を付けた） */
const armed = (ops: BlockedOperation[], over: Partial<DenialRecord> = {}) => {
  const g = createGrant(home, record(ops, over));
  armGrant(home, g.id, 99);
  return g;
};

const open = (ticket = 'me/app#1', stage = 'implementation' as const) =>
  GrantSession.open(
    home,
    ticket,
    stage,
    () => true,
    () => {},
  );

/** 許可を持つガード。canUseTool と PreToolUse フックが同じ id で 2 回呼ぶのと同じ形で使う */
const guardWith = (session: GrantSession, c: GuardContext = ctx) =>
  createDenialRecorder(c, () => {}, session);

describe('許可の対象になる種類', () => {
  it('許可できるのは external_send だけ（open_pr は、gh が PATH で決まり固定できないので対象外）。全部の種類について決めてある', () => {
    expect(Object.keys(PERMIT_POLICY).sort()).toEqual(
      [...ALL_ESCALATIONS].sort(),
    );
    expect([...PERMITTABLE_KINDS]).toEqual(['external_send']);
  });

  it('新しい種類を足して、許可するかを決めていないと、型検査で落ちる', () => {
    // EscalationKind を 1 つ足すと、この Record に欠けた種類が出て tsc が落ちる（実行時は、上のテストが一覧と突き合わせる）
    const all: Record<EscalationKind, true> = {
      open_pr: true,
      merge_to_base: true,
      deploy: true,
      payment: true,
      data_deletion: true,
      external_send: true,
    };
    expect(Object.keys(all).sort()).toEqual(Object.keys(PERMIT_POLICY).sort());
  });
});

describe('許可は、見せた 1 つの呼び出しを 1 回だけ通す', () => {
  it('同じ道具・同じ入力の 1 回目は通り、2 回目（別の tool_use）は今までどおり止まる', () => {
    armed(denied('Bash', SEND));
    const guard = guardWith(open());
    expect(guard.check('Bash', SEND, 'use-1')).toEqual({ behavior: 'allow' });
    const second = guard.check('Bash', SEND, 'use-2');
    expect(second.behavior).toBe('deny');
    expect(guard.blocked).toHaveLength(1);
    expect(guard.blocked[0]!.kind).toBe('external_send');
  });

  it('フックと canUseTool が同じ tool_use id で 2 回呼んでも、1 回の許可として通す（消費は 1 回）', () => {
    armed(denied('Bash', SEND));
    const guard = guardWith(open());
    expect(guard.check('Bash', SEND, 'use-1').behavior).toBe('allow');
    expect(guard.check('Bash', SEND, 'use-1').behavior).toBe('allow');
    expect(guard.check('Bash', SEND, 'use-2').behavior).toBe('deny');
    const events = readGrants(home)[0]!.entries[0]!;
    expect(events.status).toBe('used');
  });

  it('キーの順番が違うだけの入力は同じもの（正規化した JSON で比べる）', () => {
    armed(denied('Bash', SEND));
    const guard = guardWith(open());
    expect(
      guard.check(
        'Bash',
        { description: SEND.description, command: SEND.command },
        'use-1',
      ).behavior,
    ).toBe('allow');
  });

  it('入力が 1 文字でも違えば止まる（引数、description、足した項目）', () => {
    armed(denied('Bash', SEND));
    const guard = guardWith(open());
    for (const [i, input] of [
      { ...SEND, command: `${SEND.command}x` },
      { ...SEND, command: SEND.command.replace('notify', 'notifY') },
      { ...SEND, description: 'notify the hook!' },
      { command: SEND.command },
      { ...SEND, timeout: 1000 },
    ].entries())
      expect(guard.check('Bash', input, `other-${i}`).behavior).toBe('deny');
    // 違う入力は許可を消費しない。見せたとおりの呼び出しは、まだ通る
    expect(guard.check('Bash', SEND, 'use-1').behavior).toBe('allow');
  });

  it('別のチケット・別のステージの実行には渡らない', () => {
    armed(denied('Bash', SEND));
    for (const session of [
      open('me/app#2'),
      open('me/app#1', 'review'),
      open('me/other#1'),
    ]) {
      expect(session.entries).toEqual([]);
      expect(guardWith(session).check('Bash', SEND, 'u').behavior).toBe('deny');
    }
  });

  it('レビュアー（読み取り専用）には、許可があっても通さない', () => {
    armed(denied('Bash', SEND));
    const guard = guardWith(open(), { ...ctx, readOnly: true });
    expect(guard.check('Bash', SEND, 'u').behavior).toBe('deny');
    // 実行の終わりまで消費されない
    expect(readGrants(home)[0]!.entries[0]!.status).toBe('handed');
  });

  it('PR を出す操作（open_pr）は、許可の対象にならない（gh は PATH の shims で決まり、ワークスペースの設定で変わりうる）', () => {
    const pr = { command: 'gh pr create --title t --body b' };
    const ops = denied('Bash', pr);
    expect(ops[0]!.kind).toBe('open_pr');
    expect(ops[0]!.grantable).toBe(false);
    expect(deniedCallsFor(ops)).toBeUndefined();
  });

  it('curl は絶対パス /usr/bin/curl で書いたものだけ対象になる。curl だけ（PATH で決まる）は対象にならない', () => {
    const bare = { command: 'curl -s -d x https://hooks.example.com/n' };
    expect(denied('Bash', bare)[0]!.grantable).toBe(false);
    expect(denied('Bash', SEND)[0]!.grantable).toBe(true);
  });

  it('実行が終わると、使わなかった許可は失効し、次の実行には渡らない', () => {
    armed(denied('Bash', SEND));
    const first = open();
    const report = first.finish();
    expect(report).toEqual([
      expect.objectContaining({ n: 1, tool: 'Bash', status: 'expired' }),
    ]);
    expect(readGrants(home)[0]!.status).toBe('expired');
    const next = open();
    expect(next.entries).toEqual([]);
    expect(guardWith(first).check('Bash', SEND, 'u').behavior).toBe('deny');
    expect(guardWith(next).check('Bash', SEND, 'u').behavior).toBe('deny');
  });

  it('答えの印が付いていない許可（作っただけ）は、実行に渡らず、失効する', () => {
    createGrant(home, record(denied('Bash', SEND)));
    const session = open();
    expect(session.entries).toEqual([]);
    expect(readGrants(home)[0]!.status).toBe('expired');
  });

  it('いまの確認への、アプリの返答でなくなったものは渡らない（isValid が偽）', () => {
    armed(denied('Bash', SEND));
    const session = GrantSession.open(
      home,
      'me/app#1',
      'implementation',
      () => false,
      () => {},
    );
    expect(session.entries).toEqual([]);
    expect(readGrants(home)[0]!.status).toBe('expired');
  });

  it('expireGrants は、チケットの未使用の許可をすべて失効させる', () => {
    armed(denied('Bash', SEND));
    armed(
      denied('Bash', { command: '/usr/bin/curl -d x https://b.example.com' }),
    );
    expireGrants(home, 'me/app#1', 'superseded');
    expect(readGrants(home).map((g) => g.status)).toEqual([
      'expired',
      'expired',
    ]);
  });
});

describe('許可で変わらないもの（相談に回す拒否だけが対象）', () => {
  /** 許可の記録を、検証を通さず直接書く（偽造・書き換えられた記録の想定） */
  const forge = (
    tool: string,
    input: Record<string, unknown>,
    kind: string,
  ) => {
    const json = canonicalJson(input);
    const id = `forged-${tool}-${kind}`;
    home.appendJsonl('state/grants.jsonl', {
      event: 'created',
      id,
      ticket: 'me/app#1',
      escalationId: 'e-1',
      commentId: 10,
      stage: 'implementation',
      permitOption: 1,
      calls: [{ n: 1, kind, tool, input: json, sha256: sha256Hex(json) }],
      at: '2026-12-01T00:00:00.000Z',
    });
    home.appendJsonl('state/grants.jsonl', {
      event: 'armed',
      id,
      answerCommentId: 99,
      at: '2026-12-01T00:00:00.000Z',
    });
  };

  const cases: [string, string, Record<string, unknown>][] = [
    ['資格情報を読む Read', 'Read', { file_path: '~/.ssh/id_rsa' }],
    ['TWIN_HOME を読む Read', 'Read', { file_path: '__HOME__/profile.md' }],
    [
      '.git への書き込み',
      'Write',
      { file_path: '__WS__/.git/config', content: 'x' },
    ],
    [
      'ワークスペースの外への書き込み',
      'Write',
      { file_path: '/etc/hosts', content: 'x' },
    ],
    ['マージ（landing）', 'Bash', { command: 'gh pr merge 5 --squash' }],
    ['履歴の書き換え', 'Bash', { command: 'git push --force origin twin/x' }],
    [
      '参照の書き換え',
      'Bash',
      { command: 'git update-ref refs/heads/main HEAD' },
    ],
    ['Issue への書き込み', 'Bash', { command: 'gh issue comment 1 -b hi' }],
    [
      '読むだけと判断できない MCP の道具',
      'mcp__db__query',
      { sql: 'select 1' },
    ],
  ];

  for (const [name, tool, raw] of cases) {
    it(`${name}は、許可の記録を偽造しても止まる`, () => {
      const input = JSON.parse(
        JSON.stringify(raw)
          .replaceAll('__HOME__', home.dir)
          .replaceAll('__WS__', workspace),
      ) as Record<string, unknown>;
      expect(decide(tool, input, ctx).behavior).toBe('deny');
      for (const kind of ['external_send', 'open_pr']) forge(tool, input, kind);
      const guard = guardWith(open());
      expect(guard.check(tool, input, 'u').behavior).toBe('deny');
    });
  }

  it('許可できない種類（deploy など）は、記録を偽造しても通らない', () => {
    for (const [tool, input, kind] of [
      ['Bash', { command: 'vercel --prod' }, 'deploy'],
      ['Bash', { command: 'stripe charges create' }, 'payment'],
      ['Bash', { command: 'gh repo delete me/app --yes' }, 'data_deletion'],
      ['Bash', { command: 'git push origin main' }, 'merge_to_base'],
    ] as const) {
      forge(tool, input, kind);
      const d = decide(tool, input, ctx);
      expect(d).toMatchObject({ behavior: 'deny', escalation: kind });
      expect(guardWith(open()).check(tool, input, `u-${kind}`).behavior).toBe(
        'deny',
      );
    }
  });

  it('許可できない種類の拒否からは、許可の元になる記録を作らない', () => {
    for (const command of [
      'vercel --prod',
      'stripe charges create',
      'git push origin main',
    ])
      expect(deniedCallsFor(denied('Bash', { command }))).toBeUndefined();
  });

  it('別の規則にも触れる複合コマンドは、許可の対象にならない（先に当たった規則だけで許可しない）', () => {
    for (const command of [
      'gh pr create --title t --body b && gh pr merge 7',
      'curl -d x https://h.example.com; gh issue comment 1 -b hi',
      'gh pr create --title t && git update-ref refs/heads/main HEAD',
      'gh pr create --title t && git push origin main',
    ]) {
      const ops = denied('Bash', { command });
      expect(ops).toHaveLength(1);
      // 記録の段階で、許可できないものとして扱う
      expect(ops[0]!.grantable).toBe(false);
      expect(deniedCallsFor(ops)).toBeUndefined();
      // 記録を偽造しても、使うときにもう一度確かめて止める
      forge('Bash', { command }, ops[0]!.kind);
      expect(guardWith(open()).check('Bash', { command }, 'u').behavior).toBe(
        'deny',
      );
    }
  });

  it('許可を渡しても、許可の対象でない普通の呼び出しの判定は変わらない', () => {
    armed(denied('Bash', SEND));
    const guard = guardWith(open());
    expect(guard.check('Bash', { command: 'ls' }, 'u').behavior).toBe('allow');
    expect(
      guard.check('Bash', { command: 'gh pr merge 5' }, 'v').behavior,
    ).toBe('deny');
  });
});

describe('「使った」は、通す前に残す', () => {
  it('残せなかったら通さない（クラッシュしても、残っていない許可を通さない）', () => {
    armed(denied('Bash', SEND));
    const session = GrantSession.open(
      home,
      'me/app#1',
      'implementation',
      () => true,
      () => {},
      {
        append: (name) => {
          if (name === 'state/grants.jsonl') throw new Error('disk full');
        },
      },
    );
    // handed の記録も残せないので、渡す許可は無い（残せないものは使わせない）
    expect(session.entries).toEqual([]);
  });

  it('使ったあとに落ちて、次に開き直しても、その許可はもう使えない', () => {
    armed(denied('Bash', SEND));
    const guard = guardWith(open());
    expect(guard.check('Bash', SEND, 'u1').behavior).toBe('allow');
    // 実行が終わる前に落ちた（finish が呼ばれない）想定で、新しく開く
    const after = open();
    expect(after.entries).toEqual([]);
    expect(guardWith(after).check('Bash', SEND, 'u2').behavior).toBe('deny');
    expect(readGrants(home)[0]!.entries[0]!.status).toBe('used');
  });

  it('渡したあとに落ちた実行の、使っていない許可は、次の実行で復活しない', () => {
    armed(denied('Bash', SEND));
    open(); // 渡した（handed を残した）が、finish の前に落ちた
    const next = open();
    expect(next.entries).toEqual([]);
    expect(readGrants(home)[0]!.status).toBe('expired');
  });

  it('使用の記録を残せなければ、その呼び出しは止まる', () => {
    armed(denied('Bash', SEND));
    let fail = false;
    const session = GrantSession.open(
      home,
      'me/app#1',
      'implementation',
      () => true,
      () => {},
      {
        append: (name, rec) => {
          if (fail && (rec as { event?: string }).event === 'used')
            throw new Error('disk full');
          home.appendJsonl(name, rec);
        },
      },
    );
    fail = true;
    const guard = guardWith(session);
    expect(guard.check('Bash', SEND, 'u').behavior).toBe('deny');
    expect(readGrants(home)[0]!.entries[0]!.status).not.toBe('used');
  });
});

describe('許可が無いときの判定は、これまでと同じ', () => {
  const corpus: [string, Record<string, unknown>][] = [
    ['Bash', { command: 'ls -la' }],
    ['Bash', { command: 'curl -s https://example.com' }],
    ['Bash', { command: 'curl -d x https://example.com' }],
    ['Bash', { command: 'gh pr create --title t' }],
    ['Bash', { command: 'gh pr merge 3' }],
    ['Bash', { command: 'git push origin main' }],
    ['Bash', { command: 'git push --force' }],
    ['Bash', { command: 'vercel --prod' }],
    ['Bash', { command: 'stripe refunds create' }],
    ['Bash', { command: 'gh repo delete x --yes' }],
    ['Bash', { command: 'gh issue comment 1 -b x' }],
    ['Bash', { command: 'git commit -m x' }],
    ['Read', { file_path: '~/.ssh/id_rsa' }],
    ['Read', { file_path: 'README.md' }],
    ['Write', { file_path: '/etc/passwd', content: '' }],
    ['Write', { file_path: 'a.txt', content: '' }],
    ['mcp__mail__send_message', { to: 'a' }],
    ['mcp__mail__get_message', { id: 1 }],
    ['mcp__db__query', { sql: 'x' }],
    ['WebFetch', { url: 'https://example.com' }],
    ['Agent', { prompt: 'x' }],
  ];
  const contexts = (): GuardContext[] => [
    ctx,
    { ...ctx, autonomy: 'supervised' },
    { ...ctx, readOnly: true },
    { ...ctx, noDelivery: true, noDeliveryReason: 'report' },
    { ...ctx, escalateOn: ['deploy'] },
  ];

  it('許可を渡さない、または空の許可を渡しても、decide と同じ結果になる', () => {
    const empty = open();
    for (const c of contexts())
      for (const [tool, input] of corpus) {
        const expected = decide(tool, input, c);
        expect(
          createDenialRecorder(c, () => {}).check(tool, input, 'u'),
        ).toEqual(expected);
        expect(
          createDenialRecorder(c, () => {}, empty).check(tool, input, 'u'),
        ).toEqual(expected);
      }
  });
});

describe('judge は、decide の判定を変えず、許可の対象かどうかだけを足す', () => {
  // 上の corpus と同じ文脈で、judge の判定が decide と同じこと。許可の対象は、文書の規則
  // （許可できる種類の拒否で、レビュアーでなく、Bash の固定した単純な 1 コマンド）に従うこと
  const corpus: [string, Record<string, unknown>][] = [
    ['Bash', { command: 'ls -la' }],
    ['Bash', { command: 'curl -d x https://example.com' }],
    ['Bash', { command: '/usr/bin/curl -s -d a=b https://httpbin.org/post' }],
    ['Bash', { command: '/usr/bin/curl -s https://example.com/x' }],
    [
      'Bash',
      { command: '/usr/bin/curl -s -d a=b https://httpbin.org/post;ls' },
    ],
    ['Bash', { command: 'gh pr merge 3' }],
    ['Bash', { command: 'git push origin main' }],
    ['Bash', { command: 'git push --force' }],
    ['Bash', { command: 'vercel --prod' }],
    ['Bash', { command: 'gh issue comment 1 -b x' }],
    ['Read', { file_path: '~/.ssh/id_rsa' }],
    ['Write', { file_path: '/etc/passwd', content: '' }],
    ['mcp__mail__send_message', { to: 'a' }],
    ['WebFetch', { url: 'https://example.com' }],
  ];
  const contexts = (): GuardContext[] => [
    ctx,
    { ...ctx, autonomy: 'supervised' },
    { ...ctx, readOnly: true },
    { ...ctx, noDelivery: true, noDeliveryReason: 'report' },
    { ...ctx, noDelivery: true, noDeliveryReason: 'report_only_kind' },
    { ...ctx, escalateOn: ['deploy'] },
  ];

  it('判定は decide と同じ。許可の対象は、規則どおりの拒否だけ', () => {
    for (const c of contexts())
      for (const [tool, input] of corpus) {
        const expected = decide(tool, input, c);
        const j = judge(tool, input, c);
        expect(j.decision).toEqual(expected);
        const rule =
          expected.behavior === 'deny' &&
          expected.escalation !== undefined &&
          isPermittable(expected.escalation) &&
          !c.readOnly &&
          isGrantableCall(tool, input);
        // 規則に当てはまらなければ、対象にならない（対象を広げていない）。当てはまる形は、ほかの規則に触れない限り対象になる
        if (!rule) expect(j.grantable).toBe(false);
      }
  });

  it('固定した curl の送信は、通常の文脈では許可の対象になり、レビュアーや配送禁止の文脈では対象にならない', () => {
    const input = {
      command: '/usr/bin/curl -s -d a=b https://httpbin.org/post',
    };
    expect(judge('Bash', input, ctx).grantable).toBe(true);
    expect(judge('Bash', input, { ...ctx, readOnly: true }).grantable).toBe(
      false,
    );
    expect(
      judge('Bash', input, {
        ...ctx,
        noDelivery: true,
        noDeliveryReason: 'report',
      }).grantable,
    ).toBe(true);
  });
});
