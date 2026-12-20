import { describe, expect, it, vi } from 'vitest';
import { briefingText, createVoice } from '../src/renderer/voice';
import type { Speech } from '../src/shared/types';

const speech = (n = 4): Speech => ({
  samples: new Float32Array(n),
  sampleRate: 24000,
});

function setup(initial = false) {
  const deps = {
    speak: vi.fn<(text: string) => Promise<Speech | null>>(async () =>
      speech(),
    ),
    play: vi.fn(),
    stop: vi.fn(),
    fail: vi.fn(),
  };
  return { deps, voice: createVoice(deps, initial) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('声の入り切り', () => {
  it('切っているあいだは、状況の文も返事も読まない', async () => {
    const { deps, voice } = setup();
    voice.briefing('おかえりなさい。');
    voice.reply('終わりました。');
    await flush();
    expect(deps.speak).not.toHaveBeenCalled();
  });

  it('入れると、覚えていた状況の文を 1 度読む', async () => {
    const { deps, voice } = setup();
    voice.briefing('おかえりなさい。');
    voice.set(true);
    await flush();
    expect(deps.speak).toHaveBeenCalledWith('おかえりなさい。');
    expect(deps.play).toHaveBeenCalledTimes(1);
  });

  it('入れているときは、状況の文が変わったときだけ読む（同じ文は読み直さない）', async () => {
    const { deps, voice } = setup(true);
    voice.briefing('いま 1 件を進めています。');
    voice.briefing('いま 1 件を進めています。');
    voice.briefing('いま 2 件を進めています。');
    await flush();
    expect(deps.speak).toHaveBeenCalledTimes(2);
  });

  it('新しい返事は、読んでいるものを止めて読む', async () => {
    const { deps, voice } = setup(true);
    voice.reply('一つ目です。');
    voice.reply('二つ目です。');
    await flush();
    expect(deps.stop).toHaveBeenCalledTimes(2);
    // 古い方の音ができあがっても鳴らさない
    expect(deps.play).toHaveBeenCalledTimes(1);
  });

  it('切ると、止める。作っている途中の音も鳴らさない', async () => {
    const { deps, voice } = setup(true);
    voice.reply('長い返事です。');
    voice.set(false);
    await flush();
    expect(deps.stop).toHaveBeenCalled();
    expect(deps.play).not.toHaveBeenCalled();
  });

  it('日本語が残らない返事は、音を作らせない', async () => {
    const { deps, voice } = setup(true);
    voice.reply('```\nls\n```');
    await flush();
    expect(deps.speak).not.toHaveBeenCalled();
  });

  it('音の作成に失敗しても投げず、知らせるだけ（画面を壊さない）', async () => {
    const { deps, voice } = setup(true);
    deps.speak.mockRejectedValueOnce(new Error('モデルが見つかりません'));
    voice.reply('はい、わかりました。');
    await flush();
    expect(deps.fail).toHaveBeenCalledTimes(1);
    expect(deps.play).not.toHaveBeenCalled();
  });
});

describe('briefingText', () => {
  it('番号の参照は、見えている文字のまま渡す', () => {
    expect(
      briefingText([
        { text: 'あなたの返事を待っているのは、' },
        { ref: '#40', id: 'n-seiji/twin#40' },
        { text: ' です。' },
      ]),
    ).toBe('あなたの返事を待っているのは、#40 です。');
  });
});

describe('返事は状況の文より先', () => {
  it('返事を読んでいるあいだに状況の文が変わっても、返事を止めない', async () => {
    const { deps, voice } = setup(true);
    voice.reply('調べ終わりました。');
    await flush();
    voice.briefing('いま 1 件を進めています。');
    await flush();
    expect(deps.stop).toHaveBeenCalledTimes(1);
    expect(deps.speak).toHaveBeenCalledTimes(1);
  });

  it('返事を読み終えたあとなら、変わった状況の文を読む', async () => {
    const { deps, voice } = setup(true);
    voice.reply('調べ終わりました。');
    await flush();
    const ended = deps.play.mock.calls[0]![1] as () => void;
    ended();
    voice.briefing('いま 1 件を進めています。');
    await flush();
    expect(deps.speak).toHaveBeenLastCalledWith('いま 1 件を進めています。');
  });

  it('日本語の残らない返事は、鳴っているものを止めない', async () => {
    const { deps, voice } = setup(true);
    voice.briefing('おかえりなさい。');
    await flush();
    voice.reply('OK');
    await flush();
    expect(deps.stop).toHaveBeenCalledTimes(1);
  });
});
