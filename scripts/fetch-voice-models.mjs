// 声（R-31）のモデルを assets/voice-models に置く。Forge の generateAssets（start と package の前）から呼ぶ。
// どの版のどのファイルかは、chibi-runtime の catalog が決めている（revision、大きさ、SHA-256）。ここでは持たない。
// 置いてあって大きさと SHA-256 が合うファイルは取り直さない。合わなければ消さずに止まる（半端なモデルで動かさない）。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolve, urlOf } from 'chibi-runtime';

// 読み込み側（chibi-runtime の base）が探す並び: <dir>/<モデル名>/<ファイル>
const NAMES = [
  'chibi-tts:int4',
  'chibi-yomi:int4',
  'chibi-yomi:words',
  // 声の入力（R-33）
  'chibi-asr',
];

export const VOICE_MODELS_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'assets',
  'voice-models',
);

const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');

function valid(file, want) {
  if (!fs.existsSync(file)) return false;
  const bytes = fs.readFileSync(file);
  return bytes.length === want.size && sha256Of(bytes) === want.sha256;
}

export async function fetchVoiceModels(dir = VOICE_MODELS_DIR) {
  for (const name of NAMES) {
    const { entry, file } = resolve(name);
    const dest = path.join(dir, entry.name, file.file);
    if (valid(dest, file)) continue;
    const url = urlOf(name);
    if (!url)
      throw new Error(`${name} は catalog に revision が無く、取れません`);
    console.log(`voice-models: ${url}`);
    // 応答が無いまま start や package が止まらないように
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok)
      throw new Error(
        `voice-models: ${url} が ${response.status} ${response.statusText} を返しました`,
      );
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== file.size || sha256Of(bytes) !== file.sha256)
      throw new Error(
        `voice-models: ${name} の大きさか SHA-256 が catalog と違います（${bytes.length} バイト、${sha256Of(bytes)}）。置いていません`,
      );
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(`${dest}.part`, bytes);
    fs.renameSync(`${dest}.part`, dest);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await fetchVoiceModels();
  console.log(`voice-models: そろっています（${VOICE_MODELS_DIR}）`);
}
