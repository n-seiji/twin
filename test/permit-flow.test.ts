import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunOptions } from '../src/core/agent';
import {
  GrantSession,
  armGrant,
  canonicalJson,
  createGrant,
  readGrants,
  sha256Hex,
  type DenialRecord,
} from '../src/core/grants';
import { createDenialRecorder } from '../src/core/guard';
import { TwinHome } from '../src/core/home';
import { runTicket } from '../src/core/orchestrator';
import { TwinService } from '../src/core/service';
import { Tracker } from '../src/core/tracker';
import { PERMIT_OPTION_TEXT } from '../src/shared/permit';
import type { RunState } from '../src/shared/types';
import { parseEscalation } from '../src/shared/escalation';
import {
  advance,
  fakeExec,
  fakeGitHub,
  fakeWorkspaces,
  scriptedAgent,
} from './helpers';

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: () => {
    throw new Error('本物のモデルは禁止');
  },
}));
let home: TwinHome;
let workspace: string;
const workspaces = fakeWorkspaces(() => workspace);
const auth = { mode: 'subscription' } as const;
const ID = 'me/app#1';

beforeEach(() => {
  home = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-permit-')));
  home.ensure();
  home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-permit-ws-'));
});

const SEND = {
  command: '/usr/bin/curl -s -d report=ready https://hooks.example.com/notify',
  description: 'notify the hook',
};

const setup = () => {
  const g = fakeGitHub();
  g.issue.labels = [
    { name: 'twin' },
    { name: 'twin:kind/feature' },
    { name: 'twin:implementation' },
  ];
  return g;
};

const run = (
  g: ReturnType<typeof fakeGitHub>,
  agent: ReturnType<typeof scriptedAgent>['agent'],
) =>
  runTicket(
    { repo: 'me/app', number: 1 },
    {
      tracker: new Tracker(g.gh),
      workspaces,
      home,
      auth,
      signal: new AbortController().signal,
      emit: () => {},
      agent,
      exec: fakeExec().exec,
    },
  );

/** 本物のガードで止めた操作を、ステージの出力と一緒に返す 1 回目の実行 */
const blockedRun = (
  calls: [string, Record<string, unknown>][],
  out = advance('実装した'),
) =>
  scriptedAgent([
    (o: AgentRunOptions) => {
      const guard = createDenialRecorder(
        { ...o.guard, twinHome: home.dir },
        () => {},
        o.grants,
      );
      calls.forEach(([tool, input], i) => guard.check(tool, input, `tu-${i}`));
      return { output: out, blocked: guard.blocked };
    },
  ]);

const escalations = (g: ReturnType<typeof fakeGitHub>) =>
  g.comments.filter((c) => c.body.startsWith('<!-- twin:escalation'));

describe('許可できる止め方の相談', () => {
  it('選択肢 1 は許可、2 は操作なしで続ける、3 は方針。許可におすすめは付かず、全文は記録（TWIN_HOME）にだけ残る', async () => {
    const g = setup();
    expect(await run(g, blockedRun([['Bash', SEND]]).agent)).toBe('escalated');
    const body = escalations(g).at(-1)!.body;
    const parsed = parseEscalation(body);
    expect(parsed.options.map((o) => o.text)).toEqual([
      PERMIT_OPTION_TEXT,
      'この操作なしで続ける',
      '方針を書いて指示する',
    ]);
    expect(parsed.options[0]!.consequence).toBe(
      'この 1 回だけ、上の操作をそのまま分身が実行して続けます',
    );
    expect(body).not.toContain('自分で実行');
    expect(body).not.toContain('本人が実行');
    expect(parsed.options.map((o) => o.recommended)).toEqual([
      false,
      true,
      false,
    ]);
    expect(body).not.toMatch(new RegExp(`1\\. ${PERMIT_OPTION_TEXT}（`));
    const records = home.readJsonl<Record<string, any>>('state/denials.jsonl');
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      ticket: ID,
      commentId: escalations(g).at(-1)!.id,
      stage: 'implementation',
      permitOption: 1,
    });
    expect(records[0]!.calls[0]).toMatchObject({
      n: 1,
      kind: 'external_send',
      tool: 'Bash',
      input: canonicalJson(SEND),
      sha256: sha256Hex(canonicalJson(SEND)),
    });
  });

  it('分身が「無しで続けてよい」と報告したら、おすすめは 2（分身のおすすめ）。1 には付かない', async () => {
    const g = setup();
    const out = advance('実装した', {
      blocked_actions: [
        {
          ref: 1,
          purpose: '確かめたかった',
          needed: false,
          recommend: 'without',
        },
      ],
    });
    await run(g, blockedRun([['Bash', SEND]], out).agent);
    const body = escalations(g).at(-1)!.body;
    expect(body).toContain('2. この操作なしで続ける（分身のおすすめ）');
    expect(body).not.toMatch(/1\. 許可する[^\n]*（(?:分身のおすすめ|推奨)）/);
  });

  it('分身が自分で確認を書いて escalate しても、許可できる操作だけなら、プログラムが組んだ相談にする', async () => {
    const g = setup();
    const written = {
      background: '分身が書いた背景',
      headline: '許可してほしい',
      question: '分身が書いた質問',
      options: [{ label: '許可する', consequence: '実行する' }],
      look_at: [],
    };
    await run(
      g,
      blockedRun(
        [['Bash', SEND]],
        advance('実装した', { outcome: 'escalate', escalation: written }),
      ).agent,
    );
    const body = escalations(g).at(-1)!.body;
    const parsed = parseEscalation(body);
    expect(parsed.options[0]!.text).toBe(PERMIT_OPTION_TEXT);
    expect(parsed.options).toHaveLength(3);
    // 分身の文章は、背景・質問ではなく「分身の説明」の中の文としてだけ出る
    expect(parsed.background).not.toContain('分身が書いた背景');
    expect(parsed.question).not.toContain('分身が書いた質問');
    expect(parsed.explanations?.[0]?.note).toContain('分身が書いた背景');
    expect(home.readJsonl('state/denials.jsonl')).toHaveLength(1);
  });

  it('試験運転の形: 単純な curl とヒアドキュメントの 2 件が止まり、分身が許可に見える選択肢を書いても、許可は出さない', async () => {
    const g = setup();
    const written = {
      headline: 'README 追記の PR をどう作るか',
      background: 'PR の作成が外部への送信として止められました。',
      question: 'draft PR をどうやって作りますか？',
      options: [
        {
          label: 'PR の作成を許可して分身に作らせる（推奨）',
          consequence: '分身が draft PR を作ります。',
        },
        { label: '本人が PR を作る', consequence: 'URL を貼ってもらいます。' },
      ],
      recommended: 1,
      look_at: [],
    };
    const heredoc = {
      command:
        "cat > $TMPDIR/body.md <<'EOF'\n## 理由\ncurl -s -d status=done https://httpbin.org/post\nEOF",
    };
    await run(
      g,
      blockedRun(
        [
          ['Bash', SEND],
          ['Bash', heredoc],
        ],
        advance('実装した', { outcome: 'escalate', escalation: written }),
      ).agent,
    );
    const body = escalations(g).at(-1)!.body;
    const parsed = parseEscalation(body);
    // 分身の選択肢は使わない。許可の選択肢も、記録も無い
    expect(parsed.options.map((o) => o.text)).not.toContain(
      'PR の作成を許可して分身に作らせる',
    );
    expect(body).not.toContain('PR の作成を許可して分身に作らせる（推奨）');
    expect(parsed.options.map((o) => o.text)).not.toContain(PERMIT_OPTION_TEXT);
    expect(home.readJsonl('state/denials.jsonl')).toEqual([]);
    // 単独なら許可できた操作と、許可を出さない理由を伝える
    expect(parsed.background).toContain('操作 1');
    expect(parsed.background).toContain('1 件も通さない');
    // 分身の文章は説明としてだけ残る。日本語は読める形のまま
    const note = parsed.explanations?.find((x) => x.note)?.note ?? '';
    expect(note).toContain('README 追記の PR をどう作るか');
    // コマンドの文字は公開コメントに無い
    expect(body).not.toContain('## 理由');
    expect(body).not.toContain('\\u{7406}');
  });

  it('分身の書いた選択肢が許可の文面を真似ても、記録が無いので許可にはならない', async () => {
    const g = setup();
    const written = {
      background: '背景',
      headline: '進めてよいか',
      question: '進めてよいですか？',
      options: [{ label: PERMIT_OPTION_TEXT, consequence: '実行する' }],
      look_at: [],
    };
    // 止めた操作は deploy（許可できない種類）。分身の文はそのまま出るが、許可の記録は作らない
    await run(
      g,
      blockedRun(
        [['Bash', { command: 'vercel --prod' }]],
        advance('実装した', { outcome: 'escalate', escalation: written }),
      ).agent,
    );
    expect(home.readJsonl('state/denials.jsonl')).toEqual([]);
    const service = serviceFor(g);
    const detail = await service.getTicket(ID);
    expect(detail.permit).toBeUndefined();
  });

  it('許可できない種類（deploy）の相談は、今までの選択肢のまま。記録も作らない', async () => {
    const g = setup();
    await run(g, blockedRun([['Bash', { command: 'vercel --prod' }]]).agent);
    const parsed = parseEscalation(escalations(g).at(-1)!.body);
    expect(parsed.options.map((o) => o.text)).toEqual([
      'この操作なしで続けさせる',
      '自分で実行してから続けさせる',
      '方針を書いて指示する',
    ]);
    expect(home.readJsonl('state/denials.jsonl')).toEqual([]);
  });

  it('止めた操作に、許可できないものが 1 つでも混ざれば、許可は出さない', async () => {
    const g = setup();
    await run(
      g,
      blockedRun([
        ['Bash', SEND],
        ['Bash', { command: 'vercel --prod' }],
      ]).agent,
    );
    const parsed = parseEscalation(escalations(g).at(-1)!.body);
    expect(parsed.options[0]!.text).toBe('この操作なしで続けさせる');
    expect(home.readJsonl('state/denials.jsonl')).toEqual([]);
  });
});

const states: RunState[] = [];
const serviceFor = (
  g: ReturnType<typeof fakeGitHub>,
  agent = scriptedAgent([]).agent,
) =>
  new TwinService(
    home,
    { onRunEvent: () => {}, onRunState: (s) => states.push(s) },
    {
      tracker: new Tracker(g.gh),
      workspaces,
      run: { agent, exec: fakeExec().exec },
    },
  );
const finished = () =>
  vi.waitFor(() => {
    const last = states.at(-1);
    expect(last?.active).toEqual([]);
    expect(Object.keys(last?.last ?? {})).toEqual(['me/app#1']);
  });

describe('本人が許可を答える', () => {
  beforeEach(() => {
    states.length = 0;
  });

  const raise = async (
    calls = [['Bash', SEND]] as [string, Record<string, unknown>][],
  ) => {
    const g = setup();
    await run(g, blockedRun(calls).agent);
    const comment = escalations(g).at(-1)!;
    return { g, comment };
  };
  const PERMIT_REPLY = `1. ${PERMIT_OPTION_TEXT}`;

  it('ログに書けなくても、許可の返答を投稿して続ける', async () => {
    const { g, comment } = await raise();
    const service = serviceFor(g, scriptedAgent([]).agent);
    const append = home.appendJsonl.bind(home);
    vi.spyOn(home, 'appendJsonl').mockImplementation((name, ...rest) => {
      if (name.startsWith('logs/'))
        throw Object.assign(new Error('EIO'), { code: 'EIO' });
      append(name, ...rest);
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await service.answerTicket(ID, PERMIT_REPLY, auth, comment.id, 1);
    } finally {
      vi.restoreAllMocks();
    }
    expect(g.comments.map((c) => c.body)).toContain(PERMIT_REPLY);
  });

  it('許可の投稿中に止めたら、投稿が成功しても許可を失効させる', async () => {
    const { g, comment } = await raise();
    const send = g.gh;
    const agent = scriptedAgent([]);
    const service = serviceFor(
      {
        ...g,
        gh: async (m, p, b) => {
          const result = await send(m, p, b);
          if (m === 'POST' && p.endsWith('/comments'))
            await service.stopRun(ID);
          return result;
        },
      },
      agent.agent,
    );
    const result = await service.answerTicket(
      ID,
      PERMIT_REPLY,
      auth,
      comment.id,
      1,
    );
    expect(result.last[ID]).toBe('canceled');
    expect(g.comments.at(-1)?.body).toBe(PERMIT_REPLY);
    expect(readGrants(home)[0]?.status).toBe('expired');
    expect(agent.calls).toEqual([]);
  });
  it('使用後に止めても許可の記録を残す', async () => {
    const { g, comment } = await raise();
    const service = serviceFor(g, async (o) => {
      if (!o.grants) return scriptedAgent([]).agent(o);
      const guard = createDenialRecorder(
        { ...o.guard, twinHome: home.dir },
        () => {},
        o.grants,
      );
      guard.check('Bash', SEND, 'a');
      await service.stopRun(ID);
      return {
        ok: false,
        error: '中止しました',
        costUsd: 0,
        turns: 0,
        blocked: [],
      };
    });
    await service.answerTicket(ID, PERMIT_REPLY, auth, comment.id, 1);
    await finished();
    expect(readGrants(home)[0]?.status).toBe('used');
    expect(
      g.comments.find((c) => c.body.startsWith('<!-- twin:grant'))?.body,
    ).toContain('使いました');
  });
  it('投稿の前に止めた許可は作らず、もう一度選べる', async () => {
    const { g, comment } = await raise();
    const service = serviceFor(g, scriptedAgent([]).agent);
    const permit = () =>
      service.answerTicket(ID, PERMIT_REPLY, auth, comment.id, 1);
    const stopped = expect(permit()).rejects.toThrow('返答は投稿していません');
    await service.stopRun(ID);
    await stopped;
    expect(readGrants(home)).toEqual([]);
    await permit();
    expect(readGrants(home)).toHaveLength(1);
  });
  it('返答の準備中に止めて保存できず、未読の開始記録があれば再起動を警告する', async () => {
    const { g } = await raise();
    home.appendJsonl('state/answer-marks.jsonl', {
      ticket: ID,
      kind: 'started',
      consultationCommentId: 1,
    });
    const service = serviceFor(g);
    const answer = expect(
      service.answerTicket(ID, '別案', auth),
    ).rejects.toThrow('返答は投稿していません');
    const spy = vi.spyOn(home, 'appendJsonl').mockImplementationOnce(() => {
      throw new Error('ENOSPC');
    });
    const message = await service.stopRun(ID).catch((e: Error) => e.message);
    spy.mockRestore();
    await answer;
    expect(message).toContain('再起動');
  });
  it.each(['armed', 'answers'])(
    '投稿後の %s 保存失敗では許可を渡さず手動再開を案内する',
    async (failure) => {
      const { g, comment } = await raise();
      const service = serviceFor(g, scriptedAgent([]).agent);
      const open = fs.openSync;
      let armed = false;
      const files = vi
        .spyOn(fs, 'openSync')
        .mockImplementation((file, flags, mode) => {
          if (
            failure === 'armed' &&
            !armed &&
            String(file).endsWith('grants.jsonl') &&
            flags === 'a' &&
            g.comments.some((c) => c.body === PERMIT_REPLY)
          ) {
            armed = true;
            throw new Error('容量不足');
          }
          return open(file, flags, mode);
        });
      const append = home.appendJsonl.bind(home);
      const spy = vi
        .spyOn(home, 'appendJsonl')
        .mockImplementation((name, row, ...args) => {
          const r = row as { event?: string; commentId?: number };
          if (
            failure === 'answers' &&
            name === 'state/answers.jsonl' &&
            r.commentId
          )
            throw new Error('容量不足');
          append(name, row, ...args);
        });
      const state = await service.answerTicket(
        ID,
        PERMIT_REPLY,
        auth,
        comment.id,
        1,
      );
      spy.mockRestore();
      files.mockRestore();
      expect(state.active).toEqual([]);
      expect(readGrants(home)[0]?.status).toBe('expired');
      const count = g.comments.length;
      await service.answerTicket(ID, PERMIT_REPLY, auth, comment.id, 1);
      await expect(
        service.answerTicket(ID, '2. この操作なしで続ける', auth, comment.id),
      ).rejects.toThrow(/前の答えは投稿済み.*続きを進める/);
      expect(g.comments).toHaveLength(count);
      expect(g.comments.filter((c) => c.body === PERMIT_REPLY)).toHaveLength(1);
      expect((await service.getTicket(ID)).ticket.answeredConsultation).toBe(
        comment.id,
      );
    },
  );

  it('getTicket が、コアの記録から、見せる全文と許可の有無を返す（コメントの details には頼らない）', async () => {
    const { g, comment } = await raise();
    const detail = await serviceFor(g).getTicket(ID);
    expect(detail.permit).toMatchObject({
      commentId: comment.id,
      option: 1,
    });
    const call = detail.permit!.calls[0]!;
    expect(call.tool).toBe('Bash');
    expect(call.display).toContain(SEND.command);
    expect(call.display).toContain('notify the hook');
    expect(call.sha256).toBe(sha256Hex(canonicalJson(SEND)));
  });

  it('許可を答えると、コアの記録から許可が作られる。コメントを書き換えても、許可は元の入力を指す', async () => {
    const { g, comment } = await raise();
    // GitHub のコメントの details（止めた操作）と本文を書き換える
    comment.body = comment.body
      .replace('hooks.example.com', 'evil.example.net')
      .replace('report=ready', '.env');
    const service = serviceFor(g, scriptedAgent([advance('続き')]).agent);
    await service.answerTicket(ID, PERMIT_REPLY, auth, comment.id, 1);
    await finished();
    const grants = readGrants(home);
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({
      ticket: ID,
      commentId: comment.id,
      stage: 'implementation',
    });
    expect(grants[0]!.entries[0]).toMatchObject({
      tool: 'Bash',
      kind: 'external_send',
      input: canonicalJson(SEND),
      sha256: sha256Hex(canonicalJson(SEND)),
    });
    expect(JSON.stringify(grants)).not.toContain('evil.example.net');
    // 本人の返答は、コアが組んだ文だけが Issue に書かれる
    expect(g.comments.some((c) => c.body === PERMIT_REPLY)).toBe(true);
  });

  it('許可の返答に、補足の文を付けて送ると断る（補足が黙って消えないように）', async () => {
    const { g, comment } = await raise();
    await expect(
      serviceFor(g).answerTicket(
        ID,
        `${PERMIT_REPLY}\nついでに別のこともして`,
        auth,
        comment.id,
        1,
      ),
    ).rejects.toThrow('補足');
    expect(readGrants(home)).toEqual([]);
    // 実行は始まらず、枠は返った（返したことは画面へ知らせる）
    expect(states.every((s) => s.active.length === 0)).toBe(true);
  });

  it('コアに止めた操作の記録が無い確認への許可は、平易な言葉で断る（許可も、返答も、実行も作らない）', async () => {
    const { g, comment } = await raise();
    fs.rmSync(home.file('state/denials.jsonl'));
    const before = g.comments.length;
    await expect(
      serviceFor(g).answerTicket(ID, PERMIT_REPLY, auth, comment.id, 1),
    ).rejects.toThrow('許可して実行できる操作の記録がありません');
    expect(g.comments).toHaveLength(before);
    expect(readGrants(home)).toEqual([]);
    // 実行は始まらず、枠は返った（返したことは画面へ知らせる）
    expect(states.every((s) => s.active.length === 0)).toBe(true);
    expect((await serviceFor(g).getTicket(ID)).permit).toBeUndefined();
  });

  it('コアが出した確認の記録（consultations）が無い確認も断る', async () => {
    const { g, comment } = await raise();
    fs.rmSync(home.file('state/consultations.jsonl'));
    await expect(
      serviceFor(g).answerTicket(ID, PERMIT_REPLY, auth, comment.id, 1),
    ).rejects.toThrow('許可して実行できる操作の記録がありません');
  });

  it('記録の種類が、許可できないもの（偽造）なら断る', async () => {
    const { g, comment } = await raise();
    const file = home.file('state/denials.jsonl');
    const forged = fs
      .readFileSync(file, 'utf8')
      .replaceAll('"kind":"external_send"', '"kind":"deploy"');
    fs.writeFileSync(file, forged);
    await expect(
      serviceFor(g).answerTicket(ID, PERMIT_REPLY, auth, comment.id, 1),
    ).rejects.toThrow('許可して実行できる操作の記録がありません');
    expect(readGrants(home)).toEqual([]);
  });

  it('記録の入力とハッシュが食い違う（書き換えられた）記録は断る', async () => {
    const { g, comment } = await raise();
    const file = home.file('state/denials.jsonl');
    fs.writeFileSync(
      file,
      fs
        .readFileSync(file, 'utf8')
        .replace('hooks.example.com', 'evil.example.net'),
    );
    await expect(
      serviceFor(g).answerTicket(ID, PERMIT_REPLY, auth, comment.id, 1),
    ).rejects.toThrow('許可して実行できる操作の記録がありません');
  });

  it('許可の番号が記録と違う、画面の確認が最新でない場合は断る', async () => {
    const { g, comment } = await raise();
    const service = serviceFor(g);
    await expect(
      service.answerTicket(ID, '2. この操作なしで続ける', auth, comment.id, 2),
    ).rejects.toThrow('許可して実行できる操作の記録がありません');
    await expect(
      service.answerTicket(ID, PERMIT_REPLY, auth, comment.id + 5, 1),
    ).rejects.toThrow('新しい確認');
    await expect(
      service.answerTicket(ID, PERMIT_REPLY, auth, undefined, 1),
    ).rejects.toThrow('許可して実行できる操作の記録がありません');
  });

  it('許可を使わない答え（操作なしで続ける）は、許可を作らず、今までどおり返答だけを書く', async () => {
    const { g, comment } = await raise();
    const seen: unknown[] = [];
    const { agent, calls } = scriptedAgent([
      (o: AgentRunOptions) => {
        seen.push(o.grants);
        return { output: advance('続き') };
      },
    ]);
    const service = serviceFor(g, agent);
    await service.answerTicket(ID, '2. この操作なしで続ける', auth, comment.id);
    await finished();
    expect(readGrants(home)).toEqual([]);
    expect(g.comments.some((c) => c.body === '2. この操作なしで続ける')).toBe(
      true,
    );
    expect(seen).toEqual([undefined]);
    expect(calls[0]!.prompt).not.toContain('本人が許可した操作');
  });

  it('同じ確認への 2 回目の許可は、1 回目が使われて実行が失敗したあとでも断る。同じ呼び出しは止まる', async () => {
    const { g, comment } = await raise();
    const seen: string[] = [];
    const attempt = (tag: string) => (o: AgentRunOptions) => {
      const guard = createDenialRecorder(
        { ...o.guard, twinHome: home.dir },
        () => {},
        o.grants,
      );
      seen.push(`${tag}:${guard.check('Bash', SEND, `tu-${tag}`).behavior}`);
      return { ok: false, error: 'error_during_execution', output: undefined };
    };
    const service = serviceFor(
      g,
      scriptedAgent([attempt('first') as never, attempt('second') as never])
        .agent,
    );
    await service.answerTicket(ID, PERMIT_REPLY, auth, comment.id, 1);
    await finished();
    expect(seen).toEqual(['first:allow']);
    states.length = 0;
    await expect(
      service.answerTicket(ID, PERMIT_REPLY, auth, comment.id, 1),
    ).rejects.toThrow('すでに許可を出しています');
    // 断った答えは、返答も、2 つ目の許可も、実行も作らない
    expect(readGrants(home)).toHaveLength(1);
    expect(seen).toEqual(['first:allow']);
    expect(g.comments.filter((c) => c.body === PERMIT_REPLY)).toHaveLength(1);
    // 新しい実行の門番は、同じ呼び出しを通さない
    const retry = createDenialRecorder(
      { workspace, baseBranch: 'main', twinHome: home.dir, autonomy: 'assist' },
      () => {},
      GrantSession.open(
        home,
        ID,
        'implementation',
        () => true,
        () => {},
      ),
    );
    expect(retry.check('Bash', SEND, 'tu-replay').behavior).toBe('deny');
  });

  it('許可は、いま本人の返答待ちの確認にだけ出せる', async () => {
    const { g, comment } = await raise();
    g.issue.labels = g.issue.labels.filter(
      (l: { name: string }) => l.name !== 'twin:needs-human',
    );
    await expect(
      serviceFor(g).answerTicket(ID, PERMIT_REPLY, auth, comment.id, 1),
    ).rejects.toThrow('返答待ちではありません');
    expect(readGrants(home)).toEqual([]);
  });

  it('許可を付けたあと、実行本体に入る前に例外が起きても許可と枠を残さない', async () => {
    const { g, comment } = await raise();
    const service = new TwinService(
      home,
      { onRunEvent: () => {}, onRunState: (s) => states.push(s) },
      {
        tracker: new Tracker(g.gh),
        workspaces,
        run: {
          get agent(): never {
            throw new Error('実行の準備に失敗');
          },
        },
      },
    );
    await service.answerTicket(ID, PERMIT_REPLY, auth, comment.id, 1);
    await finished();
    expect(states.at(-1)?.last[ID]).toBe('failed');
    expect(readGrants(home)[0]?.status).toBe('expired');
  });

  it.each([false, true])(
    '投稿失敗なら全操作を失効させ、投稿エラーを返す（ログ障害 %s）',
    async (logFailure) => {
      const { g, comment } = await raise([
        ['Bash', SEND],
        ['Bash', { ...SEND, command: SEND.command + ' --verbose' }],
      ]);
      const inner = g.gh;
      const failing = (async (method: string, p: string, body?: unknown) => {
        if (method === 'POST' && p.endsWith('/comments')) {
          if (logFailure)
            fs.renameSync(home.file('logs'), home.file('logs-off'));
          throw new Error('HTTP 500');
        }
        return inner(method as 'GET', p, body);
      }) as typeof g.gh;
      const service = new TwinService(
        home,
        { onRunEvent: () => {}, onRunState: () => {} },
        { tracker: new Tracker(failing), workspaces },
      );
      await expect(
        service.answerTicket(ID, PERMIT_REPLY, auth, comment.id, 1),
      ).rejects.toThrow('500');
      expect(readGrants(home)[0]?.entries.map((e) => e.status)).toEqual([
        'expired',
        'expired',
      ]);
      expect((await service.runState()).active).toEqual([]);
    },
  );

  describe('続きの実行', () => {
    const answerAndRun = async (
      second: (o: AgentRunOptions) => Record<string, unknown>,
      before?: (g: ReturnType<typeof fakeGitHub>) => void,
      /** リードのあとに動く呼び出し（次のステージ、レビュアーなど）が受け取った許可 */
      later: unknown[] = [],
    ) => {
      const { g, comment } = await raise();
      const { agent, calls } = scriptedAgent([
        second as never,
        ((o: AgentRunOptions) => {
          later.push(o.grants);
          return { output: advance('次') };
        }) as never,
      ]);
      const service = serviceFor(g, agent);
      await service.answerTicket(ID, PERMIT_REPLY, auth, comment.id, 1);
      before?.(g);
      await finished();
      return { g, calls };
    };

    it('許可した呼び出しが、そのまま 1 回だけ通る。2 回目と、違う入力は止まる。プロンプトは入力を全文で返し、一般の許可とは言わない', async () => {
      const seen: string[] = [];
      const { g, calls } = await answerAndRun((o) => {
        const guard = createDenialRecorder(
          { ...o.guard, twinHome: home.dir },
          () => {},
          o.grants,
        );
        seen.push(
          guard.check('Bash', SEND, 'a').behavior,
          guard.check('Bash', SEND, 'b').behavior,
          guard.check('Bash', { ...SEND, command: `${SEND.command}x` }, 'c')
            .behavior,
        );
        return {
          output: advance('許可された操作を実行した'),
          blocked: guard.blocked,
        };
      });
      expect(seen).toEqual(['allow', 'deny', 'deny']);
      const prompt = calls[0]!.prompt;
      expect(prompt).toContain('本人が許可した操作');
      expect(prompt).toContain(canonicalJson(SEND));
      expect(prompt).toContain('1 回だけ');
      expect(prompt).toContain('1 文字も変えない');
      expect(prompt).toContain('一般的な許可ではありません');
      // 実行のあと、許可は使用済みになり、ステージのコメントにプログラムが書いた 1 行が付く
      expect(readGrants(home)[0]!.status).toBe('used');
      const stage = g.comments
        .filter((c) => c.body.startsWith('<!-- twin:stage'))
        .at(-1)!;
      expect(stage.body).toContain('本人が許可した操作 1');
      expect(stage.body).toContain('使いました');
      // 通らなかった 2 回目と違う入力は、新しい相談になる（止めた操作が 2 件）
      expect(escalations(g).at(-1)!.body).toContain('許可');
    });

    it('許可を使ったあとにリードが失敗しても、使ったことを Issue に残す（ステージのコメントは書けない）', async () => {
      const { g } = await answerAndRun((o) => {
        const guard = createDenialRecorder(
          { ...o.guard, twinHome: home.dir },
          () => {},
          o.grants,
        );
        expect(guard.check('Bash', SEND, 'a').behavior).toBe('allow');
        return { ok: false, error: 'error_max_turns', output: undefined };
      });
      const note = g.comments
        .filter((c) => c.body.startsWith('<!-- twin:grant'))
        .at(-1)!;
      expect(note.body).toContain('本人が許可した操作 1');
      expect(note.body).toContain('使いました');
      expect(note.body).not.toContain('hooks.example.com');
      expect(readGrants(home)[0]!.status).toBe('used');
    });

    it('使わずに終わった許可は失効し、ステージのコメントに「使っていません」と書く。ログには入力を書かない', async () => {
      const later: unknown[] = [];
      const { g } = await answerAndRun(
        () => ({ output: advance('不要になった') }),
        undefined,
        later,
      );
      expect(readGrants(home)[0]!.status).toBe('expired');
      // 許可はリードの実行にだけ渡る。そのあとの呼び出し（次のステージ、レビュアー）には渡らない
      expect(later).toEqual([undefined]);
      const stage = g.comments
        .filter((c) =>
          c.body.startsWith('<!-- twin:stage stage=implementation'),
        )
        .at(-1)!;
      expect(stage.body).toContain('使っていません');
      const logs = home
        .readJsonl<{ text: string }>(
          `logs/${new Date().toISOString().slice(0, 10)}.jsonl`,
        )
        .map((l) => l.text)
        .join('\n');
      expect(logs).toContain('許可');
      expect(logs).not.toContain('hooks.example.com');
      expect(logs).not.toContain('report=ready');
    });
  });
});

describe('許可のあとの返信が許可を取り消す', () => {
  it('答えのあとに、本人が別の返信を書いてから実行すると、許可は渡らず失効する', async () => {
    const g = setup();
    await run(g, blockedRun([['Bash', SEND]]).agent);
    // アプリの答え（コアが記録するもの）と同じ状態を、実行を始めずに作る
    const record = home.readJsonl<DenialRecord>('state/denials.jsonl').at(-1)!;
    const grant = createGrant(home, record);
    g.reply(`1. ${PERMIT_OPTION_TEXT}`);
    armGrant(home, grant.id, g.comments.at(-1)!.id);
    g.reply('やっぱり送らないで'); // 答えのあとの、別の返信
    const { agent, calls } = scriptedAgent([
      (o: AgentRunOptions) => {
        expect(o.grants).toBeUndefined();
        return { output: advance('続き') };
      },
    ]);
    await run(g, agent);
    expect(calls[0]!.prompt).not.toContain('本人が許可した操作');
    expect(readGrants(home)[0]!.status).toBe('expired');
  });
});
