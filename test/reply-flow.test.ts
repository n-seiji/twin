import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ChatTurn } from '../src/shared/chat';
import type { ReplyInterpretation } from '../src/shared/reply';
import {
  BUNDLE_LINE,
  CLOSED_PR_LINE,
  CANCELED_LINE,
  COUNTDOWN_REFUSAL,
  COUNTDOWN_SECONDS,
  LEFT_LINE,
  UNDERNEATH_LINE,
  createReplyFlow,
  isCancelWords,
  type Place,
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

const HOME = { place: 'home' } as const;

const answer: ReplyInterpretation = {
  kind: 'answer',
  interpretationId: 'id-1',
  option: 1,
  optionLabel: '案 A',
  understood: '1（案 A）として受け取りました',
};

function setup(
  interpretation: ReplyInterpretation | Error = answer,
  over: { shown?: (key: string, place: Place) => boolean } = {},
) {
  const api = {
    interpretReply: vi.fn(async () => {
      if (interpretation instanceof Error) throw interpretation;
      return interpretation;
    }),
    sendTypedReply: vi.fn(async () => ({})),
    cancelTypedReply: vi.fn(async () => undefined),
    askTwin: vi.fn(
      async (
        q: string,
        _history: ChatTurn[],
        _preview: (s: string) => void,
      ): Promise<ChatMessage> => ({
        role: 'assistant',
        text: `答え: ${q}`,
        at: '2026-12-09T00:00:00.000Z',
      }),
    ),
  };
  const host = {
    isShown: vi.fn(over.shown ?? (() => true)),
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
    await flow.submit('1 で', target, HOME);
    expect(flow.draft(target.key)).toBe('');
    expect(api.interpretReply).toHaveBeenCalledWith('me/app#1', 10, '1 で');
    expect(lines()).toEqual(['user:1 で', `assistant:${answer.understood}`]);
    expect(flow.state().phase).toEqual({
      kind: 'countdown',
      secondsLeft: COUNTDOWN_SECONDS,
      key: target.key,
      place: 'home',
      understood: answer.understood,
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
    expect(host.answered).toHaveBeenCalledWith(target, '1 で');
    expect(flow.state().phase).toEqual({ kind: 'idle' });
  });

  it('答えた相談は、その相談があった場所に 1 行へ畳まれる（あとの発言はその後ろ）', async () => {
    const { flow } = setup();
    flow.loadHistory([
      { role: 'user', text: '前の質問', at: 'a' },
      { role: 'assistant', text: '前の答え', at: 'b' },
    ]);
    expect(flow.anchor(target.key)).toBe(2);
    await flow.submit('1 で', target, HOME);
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
    await flow.submit('1 で', target, HOME);
    await vi.advanceTimersByTimeAsync(2000);
    await flow.submit('取り消して', target, HOME);
    expect(api.cancelTypedReply).toHaveBeenCalledWith('me/app#1', 'id-1');
    expect(flow.state().phase).toEqual({ kind: 'idle' });
    expect(lines().at(-1)).toBe(`assistant:${CANCELED_LINE}`);
    // 取り消した返答の文は、打ち直せるよう入力に戻る（取り消しの言葉は戻らない）
    expect(flow.draft(target.key)).toBe('1 で');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.sendTypedReply).not.toHaveBeenCalled();
    // 取り消しの文は、新しい解釈にはしない
    expect(api.interpretReply).toHaveBeenCalledTimes(1);
  });

  it('「取り消す」ボタン（cancel）でも同じ', async () => {
    const { api, flow } = setup();
    await flow.submit('1 で', target, HOME);
    await flow.cancel();
    expect(api.cancelTypedReply).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.sendTypedReply).not.toHaveBeenCalled();
  });

  it('数えているあいだの別の文は受けない（入力に残す）', async () => {
    const { api, flow, lines } = setup();
    await flow.submit('1 で', target, HOME);
    flow.setDraft(target.key, 'やっぱり 2');
    await flow.submit('やっぱり 2', target, HOME);
    expect(flow.draft(target.key)).toBe('やっぱり 2');
    expect(api.interpretReply).toHaveBeenCalledTimes(1);
    expect(lines().at(-1)).toBe(`assistant:${COUNTDOWN_REFUSAL}`);
    expect(flow.state().phase.kind).toBe('countdown');
  });

  it('数えているあいだに相談が見えなくなったら、送らずに捨てて、文を入力に戻す', async () => {
    let shown = true;
    const { api, flow, lines } = setup(answer, { shown: () => shown });
    await flow.submit('1 で', target, HOME);
    await vi.advanceTimersByTimeAsync(2000);
    shown = false;
    flow.recheck();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.cancelTypedReply).toHaveBeenCalledWith('me/app#1', 'id-1');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.sendTypedReply).not.toHaveBeenCalled();
    expect(flow.state().phase).toEqual({ kind: 'idle' });
    expect(flow.draft(target.key)).toBe('1 で');
    expect(lines().at(-1)).toBe(`assistant:${LEFT_LINE}`);
  });

  it('画面を離れる・「あとで」を押す（leave）でも同じ', async () => {
    const { api, flow } = setup();
    await flow.submit('1 で', target, HOME);
    flow.leave();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.cancelTypedReply).toHaveBeenCalledWith('me/app#1', 'id-1');
    expect(api.sendTypedReply).not.toHaveBeenCalled();
    expect(flow.draft(target.key)).toBe('1 で');
  });

  it('recheck を待たずに、0 になった時点で相談が変わっていても送らない', async () => {
    let shown = true;
    const { api, flow } = setup(answer, { shown: () => shown });
    await flow.submit('1 で', target, HOME);
    await vi.advanceTimersByTimeAsync(4000);
    shown = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.sendTypedReply).not.toHaveBeenCalled();
    expect(api.cancelTypedReply).toHaveBeenCalledWith('me/app#1', 'id-1');
  });

  it('数えている途中の 1 秒ごとに見えているかを見て、見えなくなっていたらその時点で捨てる（設定の画面を開いたとき）', async () => {
    let shown = true;
    const { api, flow, lines } = setup(answer, { shown: () => shown });
    await flow.submit('1 で', target, HOME);
    shown = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.cancelTypedReply).toHaveBeenCalledWith('me/app#1', 'id-1');
    expect(flow.state().phase).toEqual({ kind: 'idle' });
    expect(flow.draft(target.key)).toBe('1 で');
    expect(lines().at(-1)).toBe(`assistant:${LEFT_LINE}`);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.sendTypedReply).not.toHaveBeenCalled();
  });

  it('振り分けを待っているあいだに相談が変わったら、answer は捨てる', async () => {
    let shown = true;
    const { api, flow, lines } = setup(answer, { shown: () => shown });
    const pending = flow.submit('1 で', target, HOME);
    shown = false;
    await pending;
    expect(flow.draft(target.key)).toBe('1 で');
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
    await flow.submit('1 で', target, HOME);
    await vi.advanceTimersByTimeAsync(5000);
    expect(lines().at(-1)).toBe('assistant:確認がすでに変わっています');
    expect(flow.state().entries.some((e) => e.kind === 'done')).toBe(false);
    expect(host.answered).not.toHaveBeenCalled();
    expect(host.reload).toHaveBeenCalledWith(target);
    expect(flow.state().phase).toEqual({ kind: 'idle' });
    // 預かった返答を捨て、打った文を入力に戻す
    expect(api.cancelTypedReply).toHaveBeenCalledWith('me/app#1', 'id-1');
    expect(flow.draft(target.key)).toBe('1 で');
  });

  it('同時に 2 つは走らせない（振り分け中の 2 回目は受けない）', async () => {
    const { api, flow } = setup();
    const first = flow.submit('1 で', target, HOME);
    flow.setDraft(target.key, '2 で');
    await flow.submit('2 で', target, HOME);
    expect(flow.draft(target.key)).toBe('2 で');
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
    await flow.submit('マージして', target, HOME);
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
    await flow.submit('あとで', target, HOME);
    expect(host.later).toHaveBeenCalledWith(target);
    expect(lines().at(-1)).toBe('assistant:あとにします');
  });

  it('question: 文をそのまま「分身に聞く」に送り、答えを見せる（言葉の振り分けの文は履歴に入れない）', async () => {
    const { api, flow, lines } = setup({
      kind: 'question',
      understood: '質問として受け取りました',
    });
    flow.loadHistory([{ role: 'user', text: '前の質問', at: 'a' }]);
    await flow.submit('これはなぜ？', target, HOME);
    expect(api.askTwin).toHaveBeenCalledWith(
      'これはなぜ？',
      [{ role: 'user', text: '前の質問' }],
      expect.any(Function),
    );
    expect(lines()).toEqual([
      'user:前の質問',
      'user:これはなぜ？',
      'assistant:答え: これはなぜ？',
    ]);
    // 聞いた文は、あとの質問の履歴に入る
    await flow.submit('それで？', undefined, HOME);
    expect(api.askTwin).toHaveBeenLastCalledWith(
      'それで？',
      [
        { role: 'user', text: '前の質問' },
        { role: 'user', text: 'これはなぜ？' },
        { role: 'assistant', text: '答え: これはなぜ？' },
      ],
      expect.any(Function),
    );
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
    await flow.submit('バグに調査を足して', target, HOME);
    const last = flow.state().entries.at(-1);
    expect(last).toMatchObject({ kind: 'chat' });
    expect(last?.kind === 'chat' && last.message.proposal).toBe(proposal);
  });

  it('unclear: 分身の聞き返しを見せる', async () => {
    const { flow, lines } = setup({
      kind: 'unclear',
      question: 'どの選択肢ですか',
    });
    await flow.submit('うーん', target, HOME);
    expect(lines().at(-1)).toBe('assistant:どの選択肢ですか');
    // 聞き返されたら、直して打てるように、文は入力に戻る
    expect(flow.draft(target.key)).toBe('うーん');
  });

  it('stale: もう変わっていると言い、読み直す。打った文は入力に戻す', async () => {
    const { host, flow, lines } = setup({ kind: 'stale' });
    await flow.submit('1 で', target, HOME);
    expect(flow.draft(target.key)).toBe('1 で');
    expect(host.reload).toHaveBeenCalledWith(target);
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatch(/^assistant:/);
  });

  it('changed: 文では選ばせず、全部の選択肢にボタンを出させる', async () => {
    const { host, flow, lines } = setup({
      kind: 'changed',
      notice: '文面が変わっています',
    });
    await flow.submit('1 で', target, HOME);
    expect(flow.draft(target.key)).toBe('1 で');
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
    await flow.submit('1 で', target, HOME);
    expect(flow.draft(target.key)).toBe('1 で');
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
    await flow.submit('1 で', bundle, HOME);
    expect(api.cancelTypedReply).toHaveBeenCalledWith('me/app#1', 'id-1');
    expect(lines().at(-1)).toBe(`assistant:${BUNDLE_LINE}`);
    expect(flow.draft(target.key)).toBe('1 で');
    expect(flow.state().phase).toEqual({ kind: 'idle' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.sendTypedReply).not.toHaveBeenCalled();
  });

  it('方針を打ったときもまとめて送らない', async () => {
    const { api, flow, lines } = setup({
      kind: 'direction',
      interpretationId: 'id-d',
      understood: '直す',
    });
    await flow.submit('直して', bundle, HOME);
    expect(api.cancelTypedReply).toHaveBeenCalledWith('me/app#1', 'id-d');
    expect(lines().at(-1)).toBe(`assistant:${BUNDLE_LINE}`);
    await vi.advanceTimersByTimeAsync(10000);
    expect(api.sendTypedReply).not.toHaveBeenCalled();
  });

  it('later は、まとめた相談でも使える', async () => {
    const { host, flow } = setup({ kind: 'later', understood: 'あとにします' });
    await flow.submit('あとで', bundle, HOME);
    expect(host.later).toHaveBeenCalledWith(bundle);
  });
});

describe('相談が出ていないとき', () => {
  it.each([true, false])(
    '途中の返事は会話に入れず、完了時に消す（成功=%s）',
    async (ok) => {
      const { api, flow, lines } = setup();
      api.askTwin.mockImplementationOnce(async (_, __, preview) => {
        preview('途中');
        if (!ok) throw new Error('時間切れ');
        return { role: 'assistant', text: '確定', at: 'now' };
      });
      const pending = flow.submit('聞く', undefined, HOME);
      expect(flow.state().preview).toBe('途中');
      expect(lines()).toEqual(['user:聞く']);
      await pending;
      expect(flow.state().preview).toBeUndefined();
      expect(lines().at(-1)).toBe(ok ? 'assistant:確定' : 'assistant:時間切れ');
    },
  );

  it('文は「分身に聞く」に送る。失敗したら入力に残す', async () => {
    const { api, flow, lines } = setup();
    await flow.submit('いま何をしてる？', undefined, HOME);
    expect(api.interpretReply).not.toHaveBeenCalled();
    expect(lines()).toEqual([
      'user:いま何をしてる？',
      'assistant:答え: いま何をしてる？',
    ]);

    api.askTwin.mockRejectedValueOnce(new Error('予算が尽きました'));
    await flow.submit('もう一度', undefined, HOME);
    expect(flow.draft('')).toBe('もう一度');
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

describe('方針として渡す道', () => {
  const direction: ReplyInterpretation = {
    kind: 'direction',
    interpretationId: 'id-d',
    understood: '選択肢は選ばず、この文を方針として分身に渡します',
  };
  const offered = (flow: ReturnType<typeof setup>['flow']) =>
    flow.state().entries.find((e) => e.kind === 'chat' && e.direction) as
      | Extract<
          ReturnType<
            ReturnType<typeof setup>['flow']['state']
          >['entries'][number],
          { kind: 'chat' }
        >
      | undefined;

  it('direction も、answer と同じに数えてから送る', async () => {
    const { api, flow } = setup(direction);
    await flow.submit('まず調べて', target, HOME);
    expect(flow.state().phase.kind).toBe('countdown');
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.sendTypedReply).toHaveBeenCalledWith('me/app#1', 'id-d');
  });

  it('振り分けが使えなかったら、文を入力に戻し、そのまま方針として渡す道を付ける', async () => {
    const { api, flow } = setup(new Error('今月の予算を使い切りました'));
    await flow.submit('まず調べて', target, HOME);
    expect(flow.draft(target.key)).toBe('まず調べて');
    const line = offered(flow);
    expect(line?.direction?.text).toBe('まず調べて');

    api.interpretReply.mockResolvedValueOnce(direction);
    await flow.direct(line!);
    // モデルを使わない指定（direction: true）で読み、入力に戻した文は外す
    expect(api.interpretReply).toHaveBeenLastCalledWith(
      'me/app#1',
      10,
      'まず調べて',
      true,
    );
    expect(flow.draft(target.key)).toBe('');
    expect(flow.state().phase.kind).toBe('countdown');
    expect(offered(flow)).toBeUndefined();
  });

  it('同じ文が 2 回聞き返されたら、2 回目に道を付ける。1 回目には付けない', async () => {
    const { flow } = setup({ kind: 'unclear', question: 'どれですか' });
    await flow.submit('うーん', target, HOME);
    expect(offered(flow)).toBeUndefined();
    await flow.submit('うーん', target, HOME);
    expect(offered(flow)?.direction?.text).toBe('うーん');
  });

  it('別の文なら、数え直す', async () => {
    const { flow } = setup({ kind: 'unclear', question: 'どれですか' });
    await flow.submit('うーん', target, HOME);
    await flow.submit('ええと', target, HOME);
    expect(offered(flow)).toBeUndefined();
  });

  it('方針として渡す指定でも読めなかったときは、また道を付けない', async () => {
    const { api, flow } = setup(new Error('接続できません'));
    await flow.submit('まず調べて', target, HOME);
    const line = offered(flow)!;
    api.interpretReply.mockRejectedValueOnce(new Error('接続できません'));
    await flow.direct(line);
    expect(offered(flow)).toBeUndefined();
  });

  it('その相談が見えていなければ、渡さない', async () => {
    let shown = true;
    const { api, flow } = setup(new Error('だめ'), { shown: () => shown });
    await flow.submit('まず調べて', target, HOME);
    const line = offered(flow)!;
    shown = false;
    await flow.direct(line);
    expect(api.interpretReply).toHaveBeenCalledTimes(1);
  });
});

describe('入力の下書き', () => {
  it('相談ごとに持つ。同じ相談の鍵なら、ホームと面で同じ文', () => {
    const { flow } = setup();
    flow.setDraft('a@1', '書きかけ');
    expect(flow.draft('a@1')).toBe('書きかけ');
    expect(flow.draft('a@2')).toBe('');
    flow.setDraft('a@1', '');
    expect(flow.draft('a@1')).toBe('');
  });

  it('相談の中身を読み込んでいるあいだに入れた文（空の鍵）は、読み込めたら、その相談の下書きに移る。消えない', () => {
    const { flow } = setup();
    flow.setDraft('', 'バグの手順に解決策を足して');
    flow.carryDraft('', 'a@1');
    expect(flow.draft('a@1')).toBe('バグの手順に解決策を足して');
    expect(flow.draft('')).toBe('');
  });

  it('移す先に、すでに打った文があれば、それを残す（上書きしない）。移す文は空の鍵に残る', () => {
    const { flow } = setup();
    flow.setDraft('', '例');
    flow.setDraft('a@1', '書きかけ');
    flow.carryDraft('', 'a@1');
    expect(flow.draft('a@1')).toBe('書きかけ');
    expect(flow.draft('')).toBe('例');
  });

  it('移したことは、入力欄に知らせる（draft の変更として）', () => {
    const { flow } = setup();
    const seen: string[] = [];
    flow.subscribe((c) => seen.push(c));
    flow.setDraft('', '例');
    flow.carryDraft('', 'a@1');
    expect(seen).toContain('draft');
  });

  it('数えている返答を取り消すとき、そのあいだに打ち足した文の前に戻す', async () => {
    const { flow } = setup();
    await flow.submit('1 で', target, HOME);
    flow.setDraft(target.key, '追記');
    await flow.cancel();
    expect(flow.draft(target.key)).toBe('1 で\n追記');
  });

  it('下書きが変わったことを知らせる', async () => {
    const { flow } = setup();
    const seen: string[] = [];
    flow.subscribe((c) => seen.push(c));
    await flow.submit('1 で', target, HOME);
    await flow.cancel();
    expect(seen).toContain('draft');
  });
});

describe('動きの宛先', () => {
  it('本人の送信を 1 回だけ知らせ、返事が届いても再送扱いにしない', async () => {
    const { flow } = setup();
    const seen: string[] = [];
    flow.subscribe((change) => seen.push(change));
    const done = flow.submit('何をしてる？', undefined, { place: 'pane' });
    expect(seen).toContain('sent');
    await done;
    expect(seen.filter((change) => change === 'sent')).toHaveLength(1);
  });

  it('振り分け中も数えている間も、動きは、その相談の鍵を持つ', async () => {
    const { flow } = setup();
    const pending = flow.submit('1 で', target, HOME);
    expect(flow.state().phase).toEqual({
      kind: 'busy',
      what: 'interpreting',
      key: target.key,
      place: 'home',
    });
    await pending;
    expect(flow.state().phase).toMatchObject({ key: target.key });
  });

  it('相談が無いときの質問は、空の鍵', async () => {
    const { flow } = setup();
    const pending = flow.submit('いま何をしてる？', undefined, HOME);
    expect(flow.state().phase).toMatchObject({ what: 'asking', key: '' });
    await pending;
  });
});

describe('打った場所を離れたら、取り消す（ほかの場所へ引き継がない）', () => {
  /** 同じ相談が、どの場所にも出ているが、見えているのは `at` だけ */
  const visibleAt = (at: () => Place | undefined) => (_k: string, p: Place) =>
    at() === p;

  it.each(['home', 'pane', 'review'] as const)(
    '%s で打った文は、別の場所では渡さず、取り消して、文を戻し、そう言う',
    async (typed) => {
      let at: Place | undefined = typed;
      const { api, flow, lines } = setup(answer, {
        shown: visibleAt(() => at),
      });
      await flow.submit('1 で', target, { place: typed });
      expect(flow.state().phase).toMatchObject({
        kind: 'countdown',
        place: typed,
      });
      // 同じ相談を、別の場所で見ている（打った場所は見えなくなった）
      at = typed === 'home' ? 'pane' : 'home';
      await vi.advanceTimersByTimeAsync(1000);
      expect(api.cancelTypedReply).toHaveBeenCalledWith('me/app#1', 'id-1');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(api.sendTypedReply).not.toHaveBeenCalled();
      expect(flow.state().phase).toEqual({ kind: 'idle' });
      expect(flow.draft(target.key)).toBe('1 で');
      expect(lines().at(-1)).toBe(`assistant:${LEFT_LINE}`);
    },
  );

  it('場所を離れる（leave）と、その場で取り消す。別の場所に移っても送らない', async () => {
    const { api, flow } = setup(answer, { shown: () => true });
    await flow.submit('1 で', target, { place: 'review' });
    flow.leave();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.cancelTypedReply).toHaveBeenCalledTimes(1);
    expect(api.sendTypedReply).not.toHaveBeenCalled();
  });

  it('数えを終える時点でも、打った場所が見えていなければ送らない', async () => {
    let at: Place | undefined = 'review';
    const { api, flow } = setup(answer, { shown: visibleAt(() => at) });
    await flow.submit('1 で', target, { place: 'review' });
    await vi.advanceTimersByTimeAsync(4000);
    at = undefined;
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.sendTypedReply).not.toHaveBeenCalled();
    expect(api.cancelTypedReply).toHaveBeenCalledWith('me/app#1', 'id-1');
  });

  it('読み取りを待っているあいだに、打った場所が見えなくなったら、答えを使わず、捨てる', async () => {
    let at: Place | undefined = 'review';
    const { api, flow } = setup(answer, { shown: visibleAt(() => at) });
    const pending = flow.submit('1 で', target, { place: 'review' });
    at = 'home';
    await pending;
    expect(api.cancelTypedReply).toHaveBeenCalledWith('me/app#1', 'id-1');
    expect(flow.state().phase).toEqual({ kind: 'idle' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.sendTypedReply).not.toHaveBeenCalled();
  });

  it('場所は、isShown に打った場所のまま渡る', async () => {
    const { host, flow } = setup();
    await flow.submit('1 で', target, { place: 'pane' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.isShown).toHaveBeenCalledWith(target.key, 'pane');
    expect(flow.shown(target.key, 'review')).toBe(true);
    expect(host.isShown).toHaveBeenLastCalledWith(target.key, 'review');
  });
});

describe('元が別の所に残る文（「PR を見る」の指摘）は、入力の下書きに戻さない', () => {
  const REVIEW = { place: 'review', keep: true } as const;

  it('取り消したら、文は戻さない（指摘は一覧に残してある）。ほかの下書きも消さない', async () => {
    const { flow, lines } = setup();
    flow.setDraft(target.key, '書きかけ');
    await flow.submit('2. 指摘', target, REVIEW);
    expect(flow.draft(target.key)).toBe('書きかけ');
    await flow.cancel();
    expect(flow.draft(target.key)).toBe('書きかけ');
    expect(lines().at(-1)).toContain('指摘は「PR を見る」の一覧に残っています');
  });

  it('場所を離れて取り消されても、戻さない', async () => {
    const { api, flow, lines } = setup();
    await flow.submit('2. 指摘', target, REVIEW);
    flow.leave();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.cancelTypedReply).toHaveBeenCalled();
    expect(flow.draft(target.key)).toBe('');
    expect(lines().at(-1)).toContain('指摘は「PR を見る」の一覧に残っています');
    expect(lines().at(-1)).not.toContain('入力に戻しました');
  });

  it('解釈中に差分が替わっても、指摘が残る場所を知らせる', async () => {
    const { flow, lines } = setup();
    await flow.submit('2. 指摘', target, { ...REVIEW, isCurrent: () => false });
    expect(lines().at(-1)).toContain('指摘は「PR を見る」の一覧に残っています');
    expect(lines().at(-1)).not.toContain('入力に戻しました');
    expect(flow.draft(target.key)).toBe('');
  });

  it('読み取りが失敗しても、「そのまま方針として渡す」の道は付けない（選んだ選択肢としては渡らない）', async () => {
    const { flow } = setup(new Error('モデルが使えません'));
    await flow.submit('2. 指摘', target, REVIEW);
    const last = flow.state().entries.at(-1);
    expect(last).toMatchObject({ kind: 'chat' });
    expect(last).not.toHaveProperty('direction');
  });

  it('読み取りが失敗しても、戻さない', async () => {
    const { flow } = setup(new Error('モデルが使えません'));
    await flow.submit('2. 指摘', target, REVIEW);
    expect(flow.draft(target.key)).toBe('');
  });

  it('渡し終えたら、渡した文が host に伝わる（どの指摘が入っていたかは、host が決める）', async () => {
    const { host, flow } = setup();
    await flow.submit('2. 指摘', target, REVIEW);
    await vi.advanceTimersByTimeAsync(5000);
    expect(host.answered).toHaveBeenCalledWith(target, '2. 指摘');
  });

  it('keep で渡した文と同じ文を、あとで入力から打って取り消したら、そちらは下書きに戻る', async () => {
    const { flow } = setup();
    await flow.submit('2. 指摘', target, REVIEW);
    await vi.advanceTimersByTimeAsync(5000);
    await flow.submit('2. 指摘', target, HOME);
    await flow.cancel();
    expect(flow.draft(target.key)).toBe('2. 指摘');
  });
});

describe('声の入力中は送らない', () => {
  const mic = { check: vi.fn() };
  const offered = (flow: ReturnType<typeof setup>['flow']) => {
    flow.say('x');
    const entry = flow.state().entries[0];
    return {
      ...entry,
      direction: { target, place: 'home' as const, text: '方針', owner: entry },
    } as never;
  };

  it('入力の submit は渡さず、下書きも消さない。終われば渡せる', async () => {
    const { api, flow } = setup();
    flow.anchor(target.key);
    flow.setDraft(target.key, '1 で');
    flow.setDictating(mic, true);
    expect(flow.canRefreshPane()).toBe(false);
    for (const place of ['home', 'pane'] as const)
      await flow.submit('1 で', target, { place });
    expect(api.interpretReply).not.toHaveBeenCalled();
    expect(flow.draft(target.key)).toBe('1 で');
    expect(flow.state().entries.at(-1)).toMatchObject({
      message: { text: '声の入力が終わるまで、送れません' },
    });
    flow.setDictating(mic, false);
    expect(flow.canRefreshPane()).toBe(true);
    await flow.submit('1 で', target, HOME);
    expect(api.interpretReply).toHaveBeenCalledTimes(1);
  });

  it('「PR を見る」の submit は別の入力なので止めない', async () => {
    const { api, flow } = setup();
    flow.anchor(target.key);
    flow.setDictating(mic, true);
    await flow.submit('指摘', target, { place: 'review', keep: true });
    expect(api.interpretReply).toHaveBeenCalledTimes(1);
  });

  it('direct も渡さない。終われば渡せる', async () => {
    const { api, flow } = setup();
    flow.anchor(target.key);
    const from = offered(flow);
    flow.setDictating(mic, true);
    await flow.direct(from);
    expect(api.interpretReply).not.toHaveBeenCalled();
    flow.setDictating(mic, false);
    await flow.direct(from);
    expect(api.interpretReply).toHaveBeenCalledTimes(1);
  });

  it('欄が 2 つあっても、片方が終わっただけでは戻らない', async () => {
    const { api, flow } = setup();
    const other = { check: vi.fn() };
    flow.setDictating(mic, true);
    flow.setDictating(other, true);
    flow.setDictating(mic, false);
    await flow.submit('a', target, HOME);
    expect(api.interpretReply).not.toHaveBeenCalled();
    flow.setDictating(other, false);
    await flow.submit('a', target, HOME);
    expect(api.interpretReply).toHaveBeenCalledTimes(1);
  });
});

describe('閉じた PR の相談に打った文', () => {
  const closedTarget: ReplyTarget = {
    ...target,
    closedPr: { optionTexts: ['マージする', 'マージしないで終える'] },
  };

  it.each(['1', '１', '2.', '1. マージする', 'マージする', 'マージする。'])(
    '選択肢を選ぶ文（%s）は、マージの返答として送らず、案内だけを返してモデルを呼ばない',
    async (text) => {
      const { api, flow, lines } = setup();
      await flow.submit(text, closedTarget, HOME);
      expect(api.interpretReply).not.toHaveBeenCalled();
      expect(api.sendTypedReply).not.toHaveBeenCalled();
      expect(api.askTwin).not.toHaveBeenCalled();
      expect(lines().at(-1)).toBe(`assistant:${CLOSED_PR_LINE}`);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(api.sendTypedReply).not.toHaveBeenCalled();
    },
  );

  it('それ以外の文は、分身への質問として送り、固定の案内は出さない', async () => {
    const { api, flow, lines } = setup();
    await flow.submit('この PR はなぜ閉じたの？', closedTarget, HOME);
    expect(api.interpretReply).not.toHaveBeenCalled();
    expect(api.askTwin).toHaveBeenCalledTimes(1);
    expect(lines().join('\n')).not.toContain(CLOSED_PR_LINE);
  });
});

describe('選択肢の行から答える', () => {
  const origin = {
    place: 'pane',
    option: { number: 1, text: '案 A', consequence: '' },
  } as const;
  it.each(['closedPr', 'held', 'dictating', 'hidden'] as const)(
    '%s なら行の選択を受けない',
    async (mode) => {
      const { flow, api, lines } = setup(answer, {
        shown: () => mode !== 'hidden',
      });
      if (mode === 'held') await flow.submit('1', target, origin);
      const previous = lines();
      if (mode === 'dictating') flow.setDictating({ check() {} }, true);
      const to =
        mode === 'closedPr'
          ? { ...target, closedPr: { optionTexts: ['案 A'] } }
          : target;
      api.interpretReply.mockClear();
      await flow.submit('1', to, origin);
      expect(api.interpretReply).not.toHaveBeenCalled();
      expect(api.askTwin).not.toHaveBeenCalled();
      expect(lines()).toEqual(
        mode === 'dictating'
          ? ['assistant:声の入力が終わるまで、送れません']
          : previous,
      );
    },
  );
  it('声の入力の開始と終了で相談の描き直しを呼び出さない', () => {
    const { flow } = setup();
    const redraw = vi.fn();
    flow.subscribe(redraw);
    const source = { check() {} };
    flow.setDictating(source, true);
    flow.setDictating(source, false);
    expect(redraw).not.toHaveBeenCalled();
  });
  it('番号を一度だけ読み、会話には文を出し、下書きに触れない', async () => {
    const { flow, api, host, lines } = setup();
    flow.setDraft(target.key, '途中');
    await Promise.all([
      flow.submit('1', target, origin),
      flow.submit('1', target, origin),
    ]);
    expect(api.interpretReply).toHaveBeenCalledTimes(1);
    expect(api.interpretReply).toHaveBeenCalledWith(target.ticketId, 10, '1');
    expect(lines()[0]).toBe('user:案 A');
    expect(flow.draft(target.key)).toBe('途中');
    await vi.advanceTimersByTimeAsync(5000);
    expect(host.isShown).toHaveBeenCalledWith(target.key, 'pane');
    expect(api.sendTypedReply).toHaveBeenCalledTimes(1);
    expect(flow.draft(target.key)).toBe('途中');
  });
  it('押した面の入力欄が隠れたら、同じ相談がホームにあっても渡さない', async () => {
    let visible = true;
    const { flow, api, lines } = setup(answer, {
      shown: (_, place) => place === 'home' || visible,
    });
    await flow.submit('1', target, origin);
    visible = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.cancelTypedReply).toHaveBeenCalledWith(target.ticketId, 'id-1');
    expect(api.sendTypedReply).not.toHaveBeenCalled();
    expect(lines().join()).not.toContain('入力に戻');
  });
  it.each(['cancel', 'leave', 'interpret', 'send'])(
    '%s でも下書きを保つ',
    async (mode) => {
      const { flow, api, lines } = setup(
        mode === 'interpret' ? new Error('失敗') : answer,
      );
      flow.setDraft(target.key, '途中');
      if (mode === 'send')
        api.sendTypedReply.mockRejectedValueOnce(new Error('失敗'));
      await flow.submit('1', target, origin);
      if (mode === 'cancel') await flow.cancel();
      if (mode === 'leave') flow.leave();
      await vi.advanceTimersByTimeAsync(5000);
      expect(flow.draft(target.key)).toBe('途中');
      expect(lines().join()).not.toContain('入力に戻');
      if (mode !== 'send') expect(api.sendTypedReply).not.toHaveBeenCalled();
    },
  );
  it.each([
    { optionLabel: '別案' },
    { option: 2 },
    { consequence: '別の結果' },
  ])('表示と違えば捨てる %j', async (change) => {
    const { flow, api, host } = setup({ ...answer, ...change });
    await flow.submit('1', target, origin);
    expect(api.cancelTypedReply).toHaveBeenCalledWith(target.ticketId, 'id-1');
    expect(host.reload).toHaveBeenCalledWith(target);
    expect(flow.state().phase.kind).toBe('idle');
  });
});
