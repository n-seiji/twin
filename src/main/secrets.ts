import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import { replaceFile, saveFile } from '../core/atomic-file';
import { assertPrivateKey } from '../core/agent-identity';
import type {
  AuthCredentials,
  AuthMode,
  AuthSettingsUpdate,
  AuthSettingsView,
} from '../shared/types';

/**
 * 認証設定の保存。
 * サブスクリプションのログイン情報は Claude Code 自身が保存するので、ここでは扱わない。
 * 秘密の値（API キー）は safeStorage（macOS ではキーチェーンの鍵）で暗号化して保存する。
 * 暗号化が使えない環境では保存を拒否する（平文では書かない）。
 */
interface StoredSettings {
  mode: AuthMode;
  apiKey?: string; // base64（暗号化済み）
  agentAppKey?: string; // 分身用の GitHub App の秘密鍵（PEM）。base64（暗号化済み）
}

function settingsPath(): string {
  return path.join(app.getPath('userData'), 'auth.json');
}

function read(strict = false): { settings: StoredSettings; broken?: Buffer } {
  const empty: StoredSettings = { mode: 'subscription' };
  const file = settingsPath();
  let raw: Buffer;
  try {
    raw = fs.readFileSync(file);
  } catch (error) {
    if (strict && (error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw new Error(
        '認証設定を読めなかったため、設定は変更していません。' +
          file +
          ' の読み取り権限を確認してください。',
      );
    return { settings: empty };
  }
  if (!raw.length) return { settings: empty };
  try {
    const parsed = JSON.parse(raw.toString('utf8')) as Partial<StoredSettings>;
    return {
      settings: {
        mode: parsed.mode === 'apiKey' ? 'apiKey' : 'subscription',
        apiKey: parsed.apiKey,
        agentAppKey: parsed.agentAppKey,
      },
    };
  } catch {
    return { settings: empty, broken: raw };
  }
}

function write(
  patch: Partial<StoredSettings>,
  what: string,
  available: boolean,
): AuthSettingsView {
  const file = settingsPath();
  const { settings, broken } = read(true);
  const next = { ...settings, ...patch };
  const impact = '保存済みの設定は変わっていません。';
  if (broken) {
    const backup = file + '.broken';
    saveFile(
      '壊れた認証設定の退避用ファイル',
      () => replaceFile(backup, broken, { create: true, replaceEntry: true }),
      { file: backup, impact },
    );
  }
  saveFile(
    what,
    () => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      replaceFile(file, JSON.stringify(next, null, 2), { create: true });
    },
    { file, impact },
  );
  return view(next, available, !!broken);
}

const encryptionWarning =
  'OS の暗号化を確認できませんでした。キーチェーンのロックを解除して、もう一度お試しください。';
async function encryptionAvailable(): Promise<boolean> {
  try {
    return await safeStorage.isAsyncEncryptionAvailable();
  } catch {
    throw new Error(encryptionWarning);
  }
}

async function encrypt(value: string, available: boolean): Promise<string> {
  if (!available) {
    throw new Error(
      'この環境では OS の暗号化が使えないため、秘密の値を保存できません',
    );
  }
  try {
    return (await safeStorage.encryptStringAsync(value)).toString('base64');
  } catch {
    throw new Error(
      '暗号化できなかったため、保存していません。キーチェーンのロックを解除して、もう一度お試しください。',
    );
  }
}

async function decrypt(value: string | undefined): Promise<string | undefined> {
  if (!value || !(await encryptionAvailable())) return undefined;
  try {
    return (await safeStorage.decryptStringAsync(Buffer.from(value, 'base64')))
      .result;
  } catch {
    return undefined;
  }
}

function view(
  s: StoredSettings,
  available: boolean,
  broken: boolean,
): AuthSettingsView {
  return {
    mode: s.mode,
    hasApiKey: Boolean(s.apiKey),
    hasAgentAppKey: Boolean(s.agentAppKey),
    encryptionAvailable: available,
    ...(broken
      ? {
          warning:
            '前の認証設定が壊れていました。以前使っていた API キーと GitHub App の秘密鍵のうち、未設定のものを入れ直してください。',
        }
      : {}),
  };
}

export async function getAuthView(): Promise<AuthSettingsView> {
  const { settings, broken } = read(true);
  const available = await encryptionAvailable().catch(() => undefined);
  const result = view(settings, available ?? false, !!broken);
  if (available === undefined)
    result.warning = (result.warning ?? '') + encryptionWarning;
  return result;
}

export async function updateAuth(
  update: AuthSettingsUpdate,
): Promise<AuthSettingsView> {
  const v = update.apiKey?.trim();
  const available = v
    ? await encryptionAvailable()
    : await encryptionAvailable().catch(() => false);
  const patch: Partial<StoredSettings> = {};
  if (update.mode) patch.mode = update.mode;
  if (update.apiKey !== undefined)
    patch.apiKey = v ? await encrypt(v, available) : undefined;
  return write(
    patch,
    update.apiKey === undefined ? 'ログイン方法' : 'API キーとログイン方法',
    available,
  );
}

/** 秘密鍵として読めることを確かめてから、暗号化して保存する（読めない鍵は保存しない） */
export async function saveAgentAppKey(pem: string): Promise<AuthSettingsView> {
  assertPrivateKey(pem);
  const available = await encryptionAvailable();
  const key = await encrypt(pem, available);
  return write({ agentAppKey: key }, 'GitHub App の秘密鍵', available);
}

export async function clearAgentAppKey(): Promise<AuthSettingsView> {
  const available = await encryptionAvailable().catch(() => false);
  return write(
    { agentAppKey: undefined },
    'GitHub App の秘密鍵を外す変更',
    available,
  );
}

/** core に渡す認証情報。main の外（renderer）には出さない */
export async function getAuthCredentials(): Promise<AuthCredentials> {
  const { settings: s } = read();
  return {
    mode: s.mode,
    apiKey: s.mode === 'apiKey' ? await decrypt(s.apiKey) : undefined,
    agentAppKey: await decrypt(s.agentAppKey),
  };
}
