import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDictation,
  dictationError,
  sameTarget,
  type DictationState,
} from '../src/renderer/dictation';

const flush = () => vi.advanceTimersByTimeAsync(0);

function setup(
  over: Partial<{
    start: (
      onEnded: () => void,
    ) => Promise<{ stop(): Promise<Int16Array>; cancel(): void }>;
    target: () => { connected: boolean; key: string };
    transcribe: (s: Int16Array) => Promise<string>;
  }> = {},
) {
  const stop = vi.fn(async () => new Int16Array(16000));
  const cancel = vi.fn();
  const states: DictationState[] = [];
  const deps = {
    target: vi.fn(over.target ?? (() => ({ connected: true, key: 'a' }))),
    start: vi.fn(over.start ?? (async () => ({ stop, cancel }))),
    transcribe: vi.fn(over.transcribe ?? (async () => 'こんにちは')),
    insert: vi.fn(),
    change: (s: DictationState) => states.push(s),
  };
  return {
    deps,
    stop,
    cancel,
    states,
    dictation: createDictation(deps, 20_000),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('声の入力の操作', () => {
  it('押すと録音を始め、もう一度押すと止めて文字にして入れる', async () => {
    const { deps, dictation, states, stop } = setup();
    expect(dictation.state().phase).toBe('idle');
    await dictation.toggle();
    expect(dictation.state().phase).toBe('recording');
    const pending = dictation.toggle();
    expect(dictation.state()).toEqual({
      phase: 'working',
      note: '文字にしています…',
    });
    await pending;
    expect(stop).toHaveBeenCalledTimes(1);
    expect(deps.transcribe).toHaveBeenCalledWith(new Int16Array(16000));
    expect(deps.insert).toHaveBeenCalledWith('こんにちは');
    expect(dictation.state()).toEqual({ phase: 'idle', note: '' });
    expect(states.map((s) => s.phase)).toEqual([
      'starting',
      'recording',
      'working',
      'idle',
    ]);
  });

  it('20 秒たつと、押さなくても止めて文字にする', async () => {
    const { deps, dictation } = setup();
    await dictation.toggle();
    await vi.advanceTimersByTimeAsync(19_999);
    expect(deps.transcribe).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(deps.insert).toHaveBeenCalledWith('こんにちは');
    expect(dictation.state().phase).toBe('idle');
  });

  it('押して止めたあとに、20 秒の時計が残って二重に止めない', async () => {
    const { stop, dictation } = setup();
    await dictation.toggle();
    await dictation.toggle();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('聞き取れなかったら、そう言って、何も入れない', async () => {
    const { deps, dictation } = setup({ transcribe: async () => '' });
    await dictation.toggle();
    await dictation.toggle();
    expect(deps.insert).not.toHaveBeenCalled();
    expect(dictation.state()).toEqual({
      phase: 'idle',
      note: '聞き取れませんでした',
    });
  });

  it('音が空（短すぎる）なら、core に送らず聞き取れなかったと言う', async () => {
    const { deps, dictation } = setup({
      start: async () => ({
        stop: async () => new Int16Array(0),
        cancel() {},
      }),
    });
    await dictation.toggle();
    await dictation.toggle();
    expect(deps.transcribe).not.toHaveBeenCalled();
    expect(dictation.state().note).toBe('聞き取れませんでした');
  });

  it('マイクを使えなかったら、理由を言って、待ちに戻る', async () => {
    const denied = Object.assign(new Error('Permission denied'), {
      name: 'NotAllowedError',
    });
    const { dictation } = setup({
      start: async () => {
        throw denied;
      },
    });
    await dictation.toggle();
    expect(dictation.state().phase).toBe('idle');
    expect(dictation.state().note).toContain(
      'マイクの使用が許可されていません',
    );
  });

  it('文字にするのが失敗したら、理由を言って、待ちに戻る', async () => {
    const { dictation } = setup({
      transcribe: async () => {
        throw new Error(
          "Error invoking remote method 'twin:transcribe': Error: モデルが見つかりません",
        );
      },
    });
    await dictation.toggle();
    await dictation.toggle();
    expect(dictation.state().phase).toBe('idle');
    expect(dictation.state().note).toContain('モデルが見つかりません');
  });

  it('録音を止めるのに失敗しても、待ちに戻って、理由を言う', async () => {
    const { dictation } = setup({
      start: async () => ({
        stop: async () => {
          throw new Error('録音に失敗しました');
        },
        cancel() {},
      }),
    });
    await dictation.toggle();
    await dictation.toggle();
    expect(dictation.state().phase).toBe('idle');
    expect(dictation.state().note).toContain('録音に失敗しました');
  });

  it('始めている最中と文字にしている最中の押しは無視する', async () => {
    let release: (r: {
      stop(): Promise<Int16Array>;
      cancel(): void;
    }) => void = () => {};
    const { deps, dictation } = setup({
      start: () => new Promise((r) => (release = r)),
    });
    const first = dictation.toggle();
    await dictation.toggle();
    expect(deps.start).toHaveBeenCalledTimes(1);
    release({ stop: async () => new Int16Array(10), cancel() {} });
    await first;
    expect(dictation.state().phase).toBe('recording');
  });

  it('次に押したら、前のメッセージは消える', async () => {
    const { dictation } = setup({ transcribe: async () => '' });
    await dictation.toggle();
    await dictation.toggle();
    expect(dictation.state().note).not.toBe('');
    await dictation.toggle();
    expect(dictation.state().note).toBe('');
  });
});

describe('欄が変わったとき', () => {
  it('同じ欄かどうか: つながっていて、下書きの鍵が同じときだけ', () => {
    const at = { connected: true, key: 'a' };
    expect(sameTarget(at, { connected: true, key: 'a' })).toBe(true);
    expect(sameTarget(at, { connected: false, key: 'a' })).toBe(false);
    expect(sameTarget(at, { connected: true, key: 'b' })).toBe(false);
  });

  it('録っている最中に欄の鍵が変わったら、録音を捨てて待ちに戻る', async () => {
    let key = 'a';
    const { deps, dictation, cancel } = setup({
      target: () => ({ connected: true, key }),
    });
    await dictation.toggle();
    key = 'b';
    dictation.check();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(dictation.state()).toEqual({ phase: 'idle', note: '' });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(deps.transcribe).not.toHaveBeenCalled();
  });

  it('欄が画面から外れたら、録音を捨てる。変わっていなければ何もしない', async () => {
    let connected = true;
    const { dictation, cancel } = setup({
      target: () => ({ connected, key: 'a' }),
    });
    await dictation.toggle();
    dictation.check();
    expect(cancel).not.toHaveBeenCalled();
    connected = false;
    dictation.check();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('文字にしている間に欄が変わったら、入れずに捨てる', async () => {
    let key = 'a';
    const { deps, dictation } = setup({
      target: () => ({ connected: true, key }),
      transcribe: async () => {
        key = 'b';
        return 'こんにちは';
      },
    });
    await dictation.toggle();
    await dictation.toggle();
    expect(deps.insert).not.toHaveBeenCalled();
    expect(dictation.state()).toEqual({ phase: 'idle', note: '' });
  });

  it('文字にしている間に欄が外れたら、入れずに捨てる', async () => {
    let connected = true;
    const { deps, dictation } = setup({
      target: () => ({ connected, key: 'a' }),
      transcribe: async () => {
        connected = false;
        return 'こんにちは';
      },
    });
    await dictation.toggle();
    await dictation.toggle();
    expect(deps.insert).not.toHaveBeenCalled();
  });

  it('始めている最中に欄が変わったら、始まった録音をすぐ捨てる', async () => {
    let key = 'a';
    let release: (r: {
      stop(): Promise<Int16Array>;
      cancel(): void;
    }) => void = () => {};
    const cancel = vi.fn();
    const { dictation } = setup({
      target: () => ({ connected: true, key }),
      start: () => new Promise((r) => (release = r)),
    });
    const pending = dictation.toggle();
    key = 'b';
    dictation.check();
    release({ stop: async () => new Int16Array(1), cancel });
    await pending;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(dictation.state().phase).toBe('idle');
  });
});

describe('マイクが勝手に切れたとき', () => {
  it('録っている最中に切れたら、待ちに戻って、理由を言う', async () => {
    let ended: () => void = () => {};
    const { deps, dictation, cancel } = setup({
      start: async (onEnded) => {
        ended = onEnded;
        return { stop: async () => new Int16Array(1), cancel };
      },
    });
    await dictation.toggle();
    ended();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(dictation.state().phase).toBe('idle');
    expect(dictation.state().note).toContain('マイクが切れました');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(deps.transcribe).not.toHaveBeenCalled();
  });

  it('止めたあとに切れの知らせが来ても、何も変えない', async () => {
    let ended: () => void = () => {};
    const { dictation } = setup({
      start: async (onEnded) => {
        ended = onEnded;
        return { stop: async () => new Int16Array(16000), cancel() {} };
      },
    });
    await dictation.toggle();
    await dictation.toggle();
    ended();
    expect(dictation.state()).toEqual({ phase: 'idle', note: '' });
  });
});

describe('マイクの失敗の言葉', () => {
  it('許可されていない、マイクが無い、その他を分ける', () => {
    expect(dictationError({ name: 'NotAllowedError' })).toContain('許可');
    expect(dictationError({ name: 'NotFoundError' })).toContain(
      '見つかりません',
    );
    expect(dictationError(new Error('boom'))).toContain('boom');
  });
});
