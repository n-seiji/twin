import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentRunOptions, AgentRunResult } from '../src/core/agent';
import { TwinHome } from '../src/core/home';
import {
  blockedConsult,
  mergeConsult,
  parseLandingReply,
} from '../src/core/landing';
import { escalationComment } from '../src/core/prompts';
import { mismatchEscalation } from '../src/core/workspace-checks';
import { TwinService } from '../src/core/service';
import { Tracker, type GhApi } from '../src/core/tracker';
import type { Workspaces } from '../src/core/workspace';
import { parseEscalation } from '../src/shared/escalation';
import { numberWithText } from '../src/shared/reply';
import { WRITE_LABELS } from '../src/shared/reply-policy';
import {
  FIX_LABEL,
  composeComments,
  composeFixReply,
  fixOption,
  sentComments,
  type ReviewComment,
} from '../src/renderer/review-send';

const written = (
  reason: string,
  escalation: Parameters<typeof escalationComment>[2],
) => {
  const body = escalationComment('e1', reason, escalation);
  return { body, parsed: parseEscalation(body) };
};

const merge = () => {
  const r = mergeConsult({
    repo: 'me/app',
    pr: { number: 7 },
    approved: 'a'.repeat(40),
    review: { reason: 'r', lookAt: [] },
    reviewerNeeds: true,
    floorReasons: [],
    soft: [],
    sure: false,
    verify: undefined,
  });
  if (r.kind !== 'consult') throw new Error('確認のはず');
  return written('merge', r.escalation);
};

const comment = (over: Partial<ReviewComment>): ReviewComment => ({
  id: 'c1',
  text: '直して',
  head: 'h1',
  ...over,
});

describe('fixOption: 指摘を渡せる選択肢', () => {
  it('文面は、core が書いて読み戻した「直してほしい点を書く」と、言葉で選べる書く選択肢の表と同じ', () => {
    expect(WRITE_LABELS).toContain(FIX_LABEL);
    expect(merge().parsed.options.map((o) => o.text)).toContain(FIX_LABEL);
  });

  it('マージの確認では、入力の要る「直してほしい点を書く」の番号を返す', () => {
    const { parsed } = merge();
    const o = fixOption(parsed.options, 'merge');
    expect(o).toMatchObject({ text: FIX_LABEL, needsInput: true });
    expect(o?.number).toBe(2);
  });

  it('マージを止めた確認では、番号が違っても同じ文面で見つける', () => {
    const r = blockedConsult('me/app', { number: 7 }, '見出し', '背景');
    if (r.kind !== 'consult') throw new Error('確認のはず');
    const { parsed } = written('merge_blocked', r.escalation);
    expect(fixOption(parsed.options, 'merge_blocked')?.number).toBe(1);
  });

  it('同じ文面でも、作業用のコピーの状態を聞く確認（review_blocked）と、記録の無い確認には渡さない', () => {
    const { parsed } = written('review_blocked', mismatchEscalation('h', 'b'));
    expect(parsed.options.map((o) => o.text)).toContain(FIX_LABEL);
    expect(fixOption(parsed.options, 'review_blocked')).toBeUndefined();
    expect(fixOption(merge().parsed.options, undefined)).toBeUndefined();
  });

  it('その選択肢が無い確認（マージ前の最新確認など）では、渡す道が無い', () => {
    const { parsed } = written('merge_head', {
      headline: 'h',
      background: 'b',
      question: 'q',
      options: [
        { label: 'もう一度レビューさせる', consequence: 'c' },
        { label: 'そのまま確認する', consequence: 'c' },
      ],
      recommended_reason: 'r',
      look_at: [],
    });
    expect(fixOption(parsed.options, 'merge_head')).toBeUndefined();
  });
});

describe('指摘を返答の文にする', () => {
  it('場所があれば 1 行目に path:line、削除された行は（削除前）、無ければ本文だけ。複数は空行で分ける', () => {
    const text = composeComments([
      comment({ path: 'src/a.ts', line: 42, text: '  null を見て  ' }),
      comment({ path: 'src/b.ts', line: 7, removed: true, text: '消さないで' }),
      comment({ text: '全体として、テストが足りない' }),
    ]);
    expect(text).toBe(
      'src/a.ts:42\nnull を見て\n\nsrc/b.ts:7（削除前）\n消さないで\n\n全体として、テストが足りない',
    );
  });

  it('番号の「.」に続けるので、core は番号と本文に分ける（本文が数字や時間で始まっても）', () => {
    const typed = composeFixReply(2, [
      comment({ path: 'src/a.ts', line: 1, text: '3 時間後に動くのが遅い' }),
    ]);
    expect(numberWithText(typed)).toEqual({
      number: 2,
      text: 'src/a.ts:1\n3 時間後に動くのが遅い',
    });
  });
});

describe('前の版に付けた指摘', () => {
  it('行を付けた版が分からないときも前の版と同じ印を付ける', () => {
    expect(
      composeComments([comment({ path: 'a.ts', line: 1, head: '' })], 'h2'),
    ).toContain('a.ts:1（前の版の行番号）');
  });
  it('いまの版と違う版に付けた指摘は、行の番号に「前の版の行番号」の印を付けて送る', () => {
    const typed = composeFixReply(
      2,
      [
        comment({ path: 'a.ts', line: 3, text: '古い', head: 'old' }),
        comment({ path: 'b.ts', line: 4, text: '新しい', head: 'now' }),
        comment({ text: '全体', head: 'old' }),
      ],
      'now',
    );
    expect(typed).toBe(
      '2. a.ts:3（前の版の行番号）\n古い\n\nb.ts:4\n新しい\n\n全体',
    );
  });
  it('いまの版が分からないときは、印を付けない', () => {
    expect(
      composeComments([comment({ path: 'a.ts', line: 3, head: 'x' })]),
    ).toBe('a.ts:3\n直して');
  });
});

describe('sentComments: 渡した返答に入っていた指摘', () => {
  const a = comment({ id: 'a', path: 'a.ts', line: 1, text: 'A の指摘' });
  const b = comment({ id: 'b', text: 'B の指摘\n\n二段落目' });
  const c = comment({ id: 'c', path: 'c.ts', line: 9, text: 'C の指摘' });

  it('その返答を作ったときの指摘だけ。あとから足した指摘は入らない', () => {
    const sent = composeFixReply(2, [a, b]);
    expect(sentComments([a, b, c], 2, sent)).toEqual(['a', 'b']);
  });
  it('返答の下書きに入れた指摘を、本人が足して送った場合も、入っていた指摘は見つかる', () => {
    const sent = `${composeFixReply(2, [a, c])}\n\nあと、テストも`;
    expect(sentComments([a, b, c], 2, sent)).toEqual(['a', 'c']);
  });
  it('選択肢の番号が違う返答、指摘が書き直された返答は、その指摘を入っていないとする（失うより、二重に渡すほうが安い）', () => {
    expect(sentComments([a], 3, composeFixReply(2, [a]))).toEqual([]);
    expect(sentComments([a], 2, '2. a.ts:1\nA の指摘を直した文')).toEqual([]);
  });
  it('指摘の文が、別の指摘の文の一部に入っているだけでは、入っているとしない', () => {
    const short = comment({ id: 's', text: 'null' });
    const long = comment({ id: 'l', text: 'null を見て' });
    expect(sentComments([short, long], 2, composeFixReply(2, [long]))).toEqual([
      'l',
    ]);
  });
  it('前の版の印が付いて送られた指摘も、見つかる', () => {
    const old = comment({ id: 'o', path: 'a.ts', line: 3, head: 'old' });
    expect(sentComments([old], 2, composeFixReply(2, [old], 'now'))).toEqual([
      'o',
    ]);
  });
  it('番号の返答でない文（打った文の質問、別の返答）には、何も入っていない', () => {
    expect(sentComments([a], 2, '今どうなってる？')).toEqual([]);
  });
});

describe('実際の core の振り分け: モデルを呼ばず、着地が「直す」と読む', () => {
  const ID = 'me/app#1';
  const auth = { mode: 'subscription' } as const;

  async function interpret(typed: string) {
    const { body, parsed } = merge();
    const gh: GhApi = async (method, p) => {
      if (method !== 'GET') throw new Error(`書き込みは起きないはず: ${p}`);
      if (p === 'user') return { login: 'me' };
      if (p === 'repos/me/app/issues/1')
        return {
          number: 1,
          title: '課題',
          body: '本文',
          html_url: 'https://github.com/me/app/issues/1',
          state: 'open',
          updated_at: '2026-12-07T01:00:00Z',
          user: { login: 'me' },
          labels: [
            { name: 'twin' },
            { name: 'twin:kind/feature' },
            { name: 'twin:implementation' },
            { name: 'twin:needs-human' },
          ],
        };
      if (p.startsWith('repos/me/app/issues/1/comments'))
        return p.includes('page=1')
          ? [
              {
                id: 10,
                body,
                html_url: 'u',
                created_at: '2026-12-07T00:30:00Z',
                user: { login: 'me' },
              },
            ]
          : [];
      throw new Error(`知らない読み取り: ${p}`);
    };
    const home = new TwinHome(
      fs.mkdtempSync(path.join(os.tmpdir(), 'twin-rsend-')),
    );
    home.ensure();
    home.saveConfig({ ...home.loadConfig(), repos: ['me/app'] });
    home.appendJsonl('state/consultations.jsonl', {
      ticket: ID,
      commentId: 10,
      reason: 'merge',
      labels: parsed.options.map((o) => o.text),
    });
    let modelCalls = 0;
    const agent = async (_o: AgentRunOptions): Promise<AgentRunResult> => {
      modelCalls++;
      throw new Error('モデルは呼ばないはず');
    };
    const service = new TwinService(
      home,
      { onRunEvent: () => {}, onRunState: () => {} },
      { tracker: new Tracker(gh), workspaces: {} as Workspaces, agent },
    );
    const r = await service.interpretReply(ID, 10, typed, auth);
    return { r, modelCalls, service };
  }

  it('「2. 指摘」は、2（直してほしい点を書く）への答えになる', async () => {
    const typed = composeFixReply(2, [
      comment({ path: 'src/a.ts', line: 42, text: 'null を見て' }),
    ]);
    const { r, modelCalls, service } = await interpret(typed);
    expect(modelCalls).toBe(0);
    expect(r).toMatchObject({
      kind: 'answer',
      option: 2,
      optionLabel: FIX_LABEL,
    });
    if (r.kind !== 'answer') throw new Error('answer のはず');
    const kept = (
      service as unknown as {
        typedReplies: { take(id: string, t: string): { text: string } };
      }
    ).typedReplies.take(r.interpretationId, ID);
    expect(kept.text.startsWith('2. 直してほしい点を書く\n\n')).toBe(true);
    expect(kept.text).toContain('src/a.ts:42\nnull を見て');
    expect(parseLandingReply('merge', kept.text)).toBe('fix');
  });
});
