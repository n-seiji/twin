import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../src/shared/chat';
import type { ReplyInterpretation } from '../src/shared/reply';
import {
  BUNDLE_LINE,
  CANCELED_LINE,
  COUNTDOWN_REFUSAL,
  COUNTDOWN_SECONDS,
  UNDERNEATH_LINE,
  createReplyFlow,
  isCancelWords,
  type ReplyTarget,
} from '../src/renderer/reply-flow';

const target: ReplyTarget = {
  key: 'me/app#1@10',
  ticketId: 'me/app#1',
  consultationId: 10,
  bundle: false,
  title: '案 A か案 B か',
  mark: 'judgement',
};

const answer: ReplyInterpretation = {
  kind: 'answer',
  interpretationId: 'id-1',
  option: 1,
  optionLabel: '案 A',
  understood: '1（案 A）として受け取りました',
};

function setup(
  interpretation: ReplyInterpretation | Error = answer,
  over: { current?: () => boolean } = {},
) {
  const api = {
    interpretReply: vi.fn(async () => {
      if (interpretation instanceof Error) throw interpretation;
      return interpretation;
    }),
    sendTypedReply: vi.fn(async () => ({})),
    cancelTypedReply: vi.fn(async () => undefined),
    askTwin: vi.fn(
      async (q: string): Promise<ChatMessage> => ({
        role: 'assistant',
        text: `答え: ${q}`,
        at: '2026-12-09T00:00:00.000Z',
      }),
    ),
  };
  const host = {
    isCurrent: vi.fn(over.current ?? (() => true)),
    later: vi.fn(),
    reload: vi.fn(),
    answered: vi.fn(),
  };
  const flow = createReplyFlow(api, host);
  const lines = () =>
    flow
      .state()
      .entries.map((e) =>
        e.kind === 'chat'
          ? `${e.message.role}:${e.message.text}`
          : `done:${e.said}`,
      );
  return { api, host, flow, lines };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('打った文で答える', () => {
  it('answer: 受け取った文を見せ、5 秒数えてから、預かった返答の id だけを送る', async () => {
    const { api, host, flow, lines } = setup();
    flow.anchor(target.key);
    const r = await flow.submit('1 で', target);
    expect(r.restore).toBe(false);
    expect(api.interpretReply).toHaveBeenCalledWith('me/app#1', 10, '1 で');
    expect(lines()).toEqual(['user:1 で', `assistant:${answer.understood}`]);
    expect(flow.state().phase).toEqual({
      kind: 'countdown',
      secondsLeft: COUNTDOWN_SECONDS,
      key: target.key,
    });

    await vi.advanceTimersByTimeAsync(4000);
    expect(api.sendTypedReply).not.toHaveBeenCalled();
    expect(flow.state().phase).toMatchObject({
      kind: 'countdown',
      secondsLeft: 1,
    });

    await vi.advanceTimersByTimeAsync(1000);
    expect(api.sendTypedReply).toHaveBeenCalledTimes(1);
    expect(api.sendTypedReply).toHaveBeenCalledWith('me/app#1', 'id-1');
    expect(host.answered).toHaveBeenCalledWith(target);
    expect(flow.state().phase).toEqual({ kind: 'idle' });
  });

  it('答えた相談は、その相談があった場所に 1 行へ畳まれる（あとの発言はその後ろ）', async () => {
    const { flow } = setup();
    flow.loadHistory([
      { role: 'user', text: '前の質問', at: 'a' },
      { role: 'assistant', text: '前の答え', at: 'b' },
    ]);
    expect(flow.anchor(target.key)).toBe(2);
    await flow.submit('1 で', target);
    await vi.advanceTimersByTimeAsync(5000);
    const kinds = flow.state().entries.map((e) => e.kind);
    expect(kinds).toEqual(['chat', 'chat', 'done', 'chat', 'chat']);
    const done = flow.state().entries[2];
    expect(done).toMatchObject({
      kind: 'done',
      title: target.title,
      said: answer.understood,
      mark: 'judgement',
    });
  });

  it('「取り消して」と打つと、送らずに預かった返答を捨てる', async () => {
    const { api, flow, lines } = setup();
    await flow.submit('1 で', target);
    await vi.advanceTimersByTimeAsync(2000);
    await flow.submit('取り消して', target);
    expect(api.cancelTypedReply).toHaveBeenCalledWith('me/app#1', 'id-1');
    expect(flow.state().phase).toEqual({ kind: 'idle' });
    expect(lines().at(-1)).toBe(`assistant:${CANCELED_LINE}`);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.sendTypedReply).not.toHaveBeenCalled();
    // 取り消しの文は、新しい解釈にはしない
    expect(api.interpretReply).toHaveBeenCalledTimes(1);
  });

  it('「取り消す」ボタン（cancel）でも同じ', async () => {
    const { api, flow } = setup();
    await flow.submit('1 で', target);
    await flow.cancel();
    expect(api.cancelTypedReply).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.sendTypedReply).not.toHaveBeenCalled();
  });

  it('数えているあいだの別の文は受けない（入力に残す）', async () => {
    const { api, flow, lines } = setup();
    await flow.submit('1 で', target);
    const r = await flow.submit('やっぱり 2', target);
    expect(r.restore).toBe(true);
    expect(api.interpretReply).toHaveBeenCalledTimes(1);
    expect(lines().at(-1)).toBe(`assistant:${COUNTDOWN_REFUSAL}`);
    expect(flow.state().phase.kind).toBe('countdown');
  });

  it('数えているあいだに相談が変わったら、送らずに捨てる', async () => {
    let current = true;
    const { api, flow } = setup(answer, { current: () => current });
    await flow.submit('1 で', target);
    await vi.advanceTimersByTimeAsync(2000);
    current = false;
    flow.recheck();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.cancelTypedReply).toHaveBeenCalledWith('me/app#1', 'id-1');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.sendTypedReply).not.toHaveBeenCalled();
    expect(flow.state().phase).toEqual({ kind: 'idle' });
  });

  it('recheck を待たずに、0 になった時点で相談が変わっていても送らない', async () => {
    let current = true;
    const { api, flow } = setup(answer, { current: () => current });
    await flow.submit('1 で', target);
    await vi.advanceTimersByTimeAsync(4000);
    current = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.sendTypedReply).not.toHaveBeenCalled();
    expect(api.cancelTypedReply).toHaveBeenCalledWith('me/app#1', 'id-1');
  });

  it('振り分けを待っているあいだに相談が変わったら、answer は捨てる', async () => {
    let current = true;
    const { api, flow, lines } = setup(answer, { current: () => current });
    const pending = flow.submit('1 で', target);
    current = false;
    const r = await pending;
    expect(r.restore).toBe(true);
    expect(api.cancelTypedReply).toHaveBeenCalledWith('me/app#1', 'id-1');
    expect(flow.state().phase).toEqual({ kind: 'idle' });
    expect(lines()).toEqual([`assistant:${UNDERNEATH_LINE}`]);
  });

  it('送れなかったら、その文を言って相談は残し、読み直す', async () => {
    const { api, host, flow, lines } = setup();
    api.sendTypedReply.mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'twin:sendTypedReply': Error: 確認がすでに変わっています",
      ),
    );
    await flow.submit('1 で', target);
    await vi.advanceTimersByTimeAsync(5000);
    expect(lines().at(-1)).toBe('assistant:確認がすでに変わっています');
    expect(flow.state().entries.some((e) => e.kind === 'done')).toBe(false);
    expect(host.answered).not.toHaveBeenCalled();
    expect(host.reload).toHaveBeenCalledWith(target);
    expect(flow.state().phase).toEqual({ kind: 'idle' });
  });

  it('同時に 2 つは走らせない（振り分け中の 2 回目は受けない）', async () => {
    const { api, flow } = setup();
    const first = flow.submit('1 で', target);
    const second = await flow.submit('2 で', target);
    expect(second.restore).toBe(true);
    await first;
    expect(api.interpretReply).toHaveBeenCalledTimes(1);
  });
});

describe('answer 以外の振り分け', () => {
  it('needs_button: 言葉では実行しないと言い、その選択肢のボタンを出させる', async () => {
    const { api, flow, lines } = setup({
      kind: 'needs_button',
      option: 1,
      understood: '1（マージする）として受け取りました',
      notice: '言葉だけでは実行しません。ボタンで確定してください',
    });
    const r = await flow.submit('マージして', target);
    expect(r.restore).toBe(false);
    expect(lines()).toEqual([
      'user:マージして',
      'assistant:言葉だけでは実行しません。ボタンで確定してください',
    ]);
    expect(flow.forced(target.key).options.has(1)).toBe(true);
    expect(api.sendTypedReply).not.toHaveBeenCalled();
    expect(flow.state().phase).toEqual({ kind: 'idle' });
  });

  it('later: あとにする（相談の列の後ろへ）', async () => {
    const { host, flow, lines } = setup({
      kind: 'later',
      understood: 'あとにします',
    });
    await flow.submit('あとで', target);
    expect(host.later).toHaveBeenCalledWith(target);
    expect(lines().at(-1)).toBe('assistant:あとにします');
  });

  it('question: 文をそのまま「分身に聞く」に送り、答えを見せる（言葉の振り分けの文は履歴に入れない）', async () => {
    const { api, flow, lines } = setup({
      kind: 'question',
      understood: '質問として受け取りました',
    });
    flow.loadHistory([{ role: 'user', text: '前の質問', at: 'a' }]);
    await flow.submit('これはなぜ？', target);
    expect(api.askTwin).toHaveBeenCalledWith('これはなぜ？', [
      { role: 'user', text: '前の質問' },
    ]);
    expect(lines()).toEqual([
      'user:前の質問',
      'user:これはなぜ？',
      'assistant:答え: これはなぜ？',
    ]);
    // 聞いた文は、あとの質問の履歴に入る
    await flow.submit('それで？', undefined);
    expect(api.askTwin).toHaveBeenLastCalledWith('それで？', [
      { role: 'user', text: '前の質問' },
      { role: 'user', text: 'これはなぜ？' },
      { role: 'assistant', text: '答え: これはなぜ？' },
    ]);
  });

  it('procedure: 手順の変更のカード付きの答えを、そのまま会話に載せる', async () => {
    const { api, flow } = setup({
      kind: 'procedure',
      understood: '手順の変更として受け取りました',
    });
    const proposal = { id: 'p1' } as never;
    api.askTwin.mockResolvedValueOnce({
      role: 'assistant',
      text: '案です',
      at: 'x',
      proposal,
    });
    await flow.submit('バグに調査を足して', target);
    const last = flow.state().entries.at(-1);
    expect(last).toMatchObject({ kind: 'chat' });
    expect(last?.kind === 'chat' && last.message.proposal).toBe(proposal);
  });

  it('unclear: 分身の聞き返しを見せる', async () => {
    const { flow, lines } = setup({
      kind: 'unclear',
      question: 'どの選択肢ですか',
    });
    await flow.submit('うーん', target);
    expect(lines().at(-1)).toBe('assistant:どの選択肢ですか');
  });

  it('stale: もう変わっていると言い、読み直す。打った文は入力に戻す', async () => {
    const { host, flow, lines } = setup({ kind: 'stale' });
    const r = await flow.submit('1 で', target);
    expect(r.restore).toBe(true);
    expect(host.reload).toHaveBeenCalledWith(target);
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatch(/^assistant:/);
  });

  it('changed: 文では選ばせず、全部の選択肢にボタンを出させる', async () => {
    const { host, flow, lines } = setup({
      kind: 'changed',
      notice: '文面が変わっています',
    });
    const r = await flow.submit('1 で', target);
    expect(r.restore).toBe(true);
    expect(lines()).toEqual(['assistant:文面が変わっています']);
    expect(flow.forced(target.key).all).toBe(true);
    expect(host.reload).toHaveBeenCalledWith(target);
  });

  it('モデルが使えないなどの失敗: 分身の文として出し、打った文は入力に残す', async () => {
    const { flow, lines } = setup(
      new Error(
        "Error invoking remote method 'twin:interpretReply': Error: 別の質問か返答を読み取っている途中です",
      ),
    );
    const r = await flow.submit('1 で', target);
    expect(r.restore).toBe(true);
    expect(lines()).toEqual([
      'assistant:別の質問か返答を読み取っている途中です',
    ]);
    expect(flow.state().phase).toEqual({ kind: 'idle' });
  });
});

describe('まとめた相談', () => {
  const bundle: ReplyTarget = { ...target, bundle: true };

  it('answer は文では選ばせず、預かった返答を捨ててボタンを案内する', async () => {
    const { api, flow, lines } = setup();
    await flow.submit('1 で', bundle);
    expect(api.cancelTypedReply).toHaveBeenCalledWith('me/app#1', 'id-1');
    expect(lines().at(-1)).toBe(`assistant:${BUNDLE_LINE}`);
    expect(flow.state().phase).toEqual({ kind: 'idle' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.sendTypedReply).not.toHaveBeenCalled();
  });

  it('later は、まとめた相談でも使える', async () => {
    const { host, flow } = setup({ kind: 'later', understood: 'あとにします' });
    await flow.submit('あとで', bundle);
    expect(host.later).toHaveBeenCalledWith(bundle);
  });
});

describe('相談が出ていないとき', () => {
  it('文は「分身に聞く」に送る。失敗したら入力に残す', async () => {
    const { api, flow, lines } = setup();
    await flow.submit('いま何をしてる？', undefined);
    expect(api.interpretReply).not.toHaveBeenCalled();
    expect(lines()).toEqual([
      'user:いま何をしてる？',
      'assistant:答え: いま何をしてる？',
    ]);

    api.askTwin.mockRejectedValueOnce(new Error('予算が尽きました'));
    const r = await flow.submit('もう一度', undefined);
    expect(r.restore).toBe(true);
    expect(lines().at(-1)).toBe('assistant:予算が尽きました');
    expect(lines()).not.toContain('user:もう一度');
  });
});

describe('isCancelWords', () => {
  it('取り消し・やめるの言葉だけを取り消しとみなす', () => {
    expect(isCancelWords('取り消して')).toBe(true);
    expect(isCancelWords(' やめて。')).toBe(true);
    expect(isCancelWords('やめておくのはどう？')).toBe(false);
    expect(isCancelWords('1 で')).toBe(false);
  });
});
