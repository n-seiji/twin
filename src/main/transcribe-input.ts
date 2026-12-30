import { MAX_TRANSCRIBE_SAMPLES } from '../shared/pcm';

/** 画面から IPC で来た音を、core に渡す前に確かめる。通れば、そのまま返す */
export function checkSamples(value: unknown): Int16Array {
  if (!(value instanceof Int16Array))
    throw new Error('聞き取る音が Int16Array ではありません');
  // 大きな ArrayBuffer の一部だけを指す view は、裏の領域ごと core へ複製されてしまう
  if (value.byteLength !== value.buffer.byteLength)
    throw new Error('聞き取る音の裏の領域が、音より大きいです');
  if (value.length > MAX_TRANSCRIBE_SAMPLES)
    throw new Error('聞き取る音が長すぎます（30 秒まで）');
  return value;
}
