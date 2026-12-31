import {
  ASR_SAMPLE_RATE,
  floatToInt16,
  MAX_DICTATION_SECONDS,
} from '../shared/pcm';
import { errorText } from './dom';

/**
 * 声の入力（R-33）の操作。押すと録り、もう一度押すか 20 秒たつと止めて、core で文字にして入力欄に入れる。
 * 録る・文字にする・入れるは deps で渡す（DOM と Electron に触れずに動きを確かめられるように）。
 */

export type DictationPhase = 'idle' | 'starting' | 'recording' | 'working';
export interface DictationState {
  phase: DictationPhase;
  /** 欄の近くに出す 1 行（失敗と「聞き取れませんでした」）。空なら出さない */
  note: string;
}

/** 録音の 1 回分。stop は録音を止め、マイクを手放して、16 kHz モノラルの音を返す。cancel は音を捨てて、マイクを手放す */
export interface Recording {
  stop(): Promise<Int16Array>;
  cancel(): void;
}

/** 声を入れる欄の、いまの姿。録り始めたときと同じ欄でなければ、入れない */
export interface Target {
  connected: boolean;
  key: string;
}

/** つながっていて、下書きの鍵が同じときだけ、同じ欄 */
export function sameTarget(began: Target, now: Target): boolean {
  return now.connected && began.connected && now.key === began.key;
}

export interface DictationDeps {
  /** onEnded は、マイクが自分で止めたとき（抜かれた、権限を外されたなど。stop と cancel の結果は含まない）に呼ぶ */
  start(onEnded: () => void): Promise<Recording>;
  target(): Target;
  /** 欄が見えているか。隠れたら録音は捨てるが、文字にしている途中のものは隠れた欄に入れる（話した内容を失わない） */
  visible(): boolean;
  transcribe(samples: Int16Array): Promise<string>;
  insert(text: string): void;
  change(state: DictationState): void;
}

/** 録音中・文字起こし中は送れない。送ると、先に打った文だけが出て、あとから文字になった結果が空の欄に残る */
export const SEND_WAIT_NOTE = '声の入力が終わるまで、送れません';

/** 送ってよいのは、声の入力が何もしていないときだけ。送れないときは、欄の近くに出す 1 行を返す */
export function sendBlock(phase: DictationPhase): string | undefined {
  if (phase === 'idle') return undefined;
  return phase === 'working' ? WORKING_NOTE : SEND_WAIT_NOTE;
}

export const WORKING_NOTE = '文字にしています…';
export const NOTHING_HEARD = '聞き取れませんでした';
export const MIC_LOST = 'マイクが切れました。もう一度押してください';

export function dictationError(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'マイクの使用が許可されていません。システム設定の「プライバシーとセキュリティ」→「マイク」で twin を許可してください';
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return 'マイクが見つかりません';
  if (name === 'NotReadableError')
    return 'マイクを使えません（ほかのアプリが使っているかもしれません）';
  return `声を入力できませんでした: ${errorText(error)}`;
}

export function createDictation(
  deps: DictationDeps,
  limitMs = MAX_DICTATION_SECONDS * 1000,
) {
  let current: DictationState = { phase: 'idle', note: '' };
  let recording: Recording | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let began: Target = { connected: false, key: '' };
  // 遅れて届いたマイクを、次の録音と取り違えない。
  let attempt = 0;
  const set = (phase: DictationPhase, note = '') => {
    current = { phase, note };
    deps.change(current);
  };

  async function finish(): Promise<void> {
    clearTimeout(timer);
    const active = recording;
    recording = undefined;
    if (!active) return;
    set('working', WORKING_NOTE);
    const origin = began;
    try {
      const samples = await active.stop();
      const text = samples.length ? await deps.transcribe(samples) : '';
      // 待っているあいだに欄が外れた・別の相談になったら、別の下書きに入れない
      if (!sameTarget(origin, deps.target())) return set('idle');
      if (!text) return set('idle', NOTHING_HEARD);
      deps.insert(text);
      set('idle');
    } catch (error) {
      console.error('dictation:', error);
      set('idle', dictationError(error));
    }
  }

  /** 録っている途中の録音を捨てて待ちに戻る。始めている最中なら、始まりしだい捨てる */
  function drop(why: 'moved' | 'ended'): void {
    if (current.phase !== 'starting' && current.phase !== 'recording') return;
    attempt++;
    clearTimeout(timer);
    recording?.cancel();
    recording = undefined;
    set('idle', why === 'ended' ? MIC_LOST : '');
  }

  return {
    state: () => current,
    dispose: () => drop('moved'),
    /** 欄が外れたか、隠れたか、別の相談になったかを確かめ、そうなら録音を捨てる（マイクを手放す） */
    check(): void {
      if (current.phase === 'idle' || current.phase === 'working') return;
      if (!deps.visible() || !sameTarget(began, deps.target())) drop('moved');
    },
    async toggle(): Promise<void> {
      if (current.phase === 'recording') return finish();
      if (current.phase !== 'idle') return;
      const mine = ++attempt;
      began = deps.target();
      set('starting');
      let started: Recording;
      try {
        started = await deps.start(() => {
          if (mine === attempt) drop('ended');
        });
      } catch (error) {
        if (mine !== attempt) return;
        console.error('dictation:', error);
        return set('idle', dictationError(error));
      }
      if (mine !== attempt) {
        started.cancel();
        return;
      }
      recording = started;
      set('recording');
      timer = setTimeout(() => void finish(), limitMs);
    },
  };
}

/** マイクで録る。MediaRecorder で録って、止めたときに 16 kHz・モノラルに直す（AudioWorklet は画面の CSP と file:// で厄介なので使わない） */
export async function startMicrophone(onEnded: () => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  // macOS のマイクの表示は、トラックを止めるまで消えない
  const release = () => stream.getTracks().forEach((track) => track.stop());
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream);
  } catch (error) {
    release();
    throw error;
  }
  // track.stop() では ended は来ない。来るのは、マイクが抜かれた・権限が外れたときなど、こちらが止めていないとき
  for (const track of stream.getAudioTracks())
    track.addEventListener('ended', onEnded);
  const chunks: Blob[] = [];
  recorder.addEventListener('dataavailable', (e) => {
    if (e.data.size) chunks.push(e.data);
  });
  const stopped = new Promise<void>((resolve, reject) => {
    recorder.addEventListener('stop', () => resolve());
    recorder.addEventListener('error', () =>
      reject(new Error('録音に失敗しました')),
    );
  });
  // 止める前に失敗したとき、stop() で待つまでは未処理にならないように（失敗は stop() で投げる）
  stopped.catch(() => undefined);
  recorder.start();
  return {
    async stop() {
      try {
        if (recorder.state !== 'inactive') recorder.stop();
        await stopped;
      } finally {
        release();
      }
      return toSamples(new Blob(chunks, { type: recorder.mimeType }));
    },
    cancel() {
      release();
      if (recorder.state !== 'inactive') recorder.stop();
    },
  };
}

/** 16 kHz の OfflineAudioContext で直接デコードする（デコードの中で、高品質なリサンプラで 16 kHz になる）。ステレオは平均してモノラルにする */
async function toSamples(blob: Blob): Promise<Int16Array> {
  if (!blob.size) return new Int16Array(0);
  const decoded = await new OfflineAudioContext(
    1,
    1,
    ASR_SAMPLE_RATE,
  ).decodeAudioData(await blob.arrayBuffer());
  const mono = new Float32Array(decoded.length);
  for (let c = 0; c < decoded.numberOfChannels; c++) {
    const channel = decoded.getChannelData(c);
    for (let i = 0; i < mono.length; i++) mono[i] += channel[i];
  }
  if (decoded.numberOfChannels > 1)
    for (let i = 0; i < mono.length; i++) mono[i] /= decoded.numberOfChannels;
  return floatToInt16(mono);
}
