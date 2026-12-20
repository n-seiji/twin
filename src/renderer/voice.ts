import type { Briefing } from './briefing';
import { speechText } from '../shared/speech';
import type { Speech } from '../shared/types';

/**
 * 声（R-31）。読み上げる文を決め、core に音を作らせ、鳴らす。DOM に触らない（ボタンは home-view が持つ）。
 * 鳴らすのは 1 つだけ。新しく読むものは、読んでいるものを止める。切れば止まる。
 * 読み上げの失敗で画面を壊さない（console に出すだけ）
 */

export interface VoiceDeps {
  speak(text: string): Promise<Speech | null>;
  /** 鳴らす。前に鳴らしていたものは止めて、新しいものを鳴らす */
  play(speech: Speech): void;
  stop(): void;
  fail(error: unknown): void;
}

export interface Voice {
  on(): boolean;
  set(on: boolean): void;
  /** いまのホームの状況の文。切っていても覚え、入れたときに 1 度読む。入れているときは、文が変わったときだけ読む */
  briefing(text: string): void;
  /** 分身の新しい返事（履歴の読み込みではないもの） */
  reply(text: string): void;
}

/** 状況の文を、声に出す文字列にする（番号の参照は「#31」のまま渡し、speechText が「31 番」にする） */
export const briefingText = (b: Briefing): string =>
  b.map((s) => ('ref' in s ? s.ref : s.text)).join('');

export function createVoice(deps: VoiceDeps, initial = false): Voice {
  let enabled = initial;
  let latest: string | undefined;
  // 新しい読み上げが来たら、前のものの音が出来上がっても鳴らさない
  let turn = 0;

  async function say(raw: string): Promise<void> {
    const text = speechText(raw);
    const mine = ++turn;
    deps.stop();
    if (!text) return;
    try {
      const speech = await deps.speak(text);
      if (speech && enabled && mine === turn) deps.play(speech);
    } catch (error) {
      deps.fail(error);
    }
  }

  return {
    on: () => enabled,
    set(on) {
      if (on === enabled) return;
      enabled = on;
      if (!on) {
        turn++;
        deps.stop();
      } else if (latest) void say(latest);
    },
    briefing(text) {
      if (text === latest) return;
      latest = text;
      if (enabled) void say(text);
    },
    reply(text) {
      if (enabled) void say(text);
    },
  };
}

/** Web Audio で鳴らす（画面の CSP は blob: や <audio> を許さないので、波形を直接渡す） */
export function webAudioPlayer(): Pick<VoiceDeps, 'play' | 'stop'> {
  let context: AudioContext | undefined;
  let source: AudioBufferSourceNode | undefined;
  const stop = () => {
    try {
      source?.stop();
    } catch {
      // 鳴り終わったものは止められない
    }
    source = undefined;
  };
  return {
    stop,
    play(speech) {
      stop();
      context ??= new AudioContext({ sampleRate: speech.sampleRate });
      void context.resume();
      const buffer = context.createBuffer(
        1,
        speech.samples.length,
        speech.sampleRate,
      );
      buffer.getChannelData(0).set(speech.samples);
      const next = context.createBufferSource();
      next.buffer = buffer;
      next.connect(context.destination);
      next.onended = () => {
        if (source === next) source = undefined;
      };
      next.start();
      source = next;
    },
  };
}
