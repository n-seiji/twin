import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import type { AuthCredentials, AuthMode, AuthSettingsUpdate, AuthSettingsView } from '../shared/types';

/**
 * 認証設定の保存。
 * 秘密の値（OAuth トークン、API キー）は safeStorage（macOS ではキーチェーンの鍵）で暗号化して保存する。
 * 暗号化が使えない環境では保存を拒否する（平文では書かない）。
 */
interface StoredSettings {
  mode: AuthMode;
  oauthToken?: string; // base64（暗号化済み）
  apiKey?: string; // base64（暗号化済み）
}

function settingsPath(): string {
  return path.join(app.getPath('userData'), 'auth.json');
}

function read(): StoredSettings {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath(), 'utf8')) as Partial<StoredSettings>;
    return {
      mode: parsed.mode === 'apiKey' ? 'apiKey' : 'subscription',
      oauthToken: parsed.oauthToken,
      apiKey: parsed.apiKey,
    };
  } catch {
    return { mode: 'subscription' };
  }
}

function write(settings: StoredSettings): void {
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2), { mode: 0o600 });
}

async function encrypt(value: string): Promise<string> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error('この環境では OS の暗号化が使えないため、秘密の値を保存できません');
  }
  return (await safeStorage.encryptStringAsync(value)).toString('base64');
}

async function decrypt(value: string | undefined): Promise<string | undefined> {
  if (!value || !(await safeStorage.isAsyncEncryptionAvailable())) return undefined;
  try {
    return (await safeStorage.decryptStringAsync(Buffer.from(value, 'base64'))).result;
  } catch {
    return undefined;
  }
}

export async function getAuthView(): Promise<AuthSettingsView> {
  const s = read();
  return {
    mode: s.mode,
    hasOauthToken: Boolean(s.oauthToken),
    hasApiKey: Boolean(s.apiKey),
    encryptionAvailable: await safeStorage.isAsyncEncryptionAvailable(),
  };
}

export async function updateAuth(update: AuthSettingsUpdate): Promise<AuthSettingsView> {
  const s = read();
  if (update.mode) s.mode = update.mode;
  if (update.oauthToken !== undefined) {
    const v = update.oauthToken.trim();
    s.oauthToken = v ? await encrypt(v) : undefined;
  }
  if (update.apiKey !== undefined) {
    const v = update.apiKey.trim();
    s.apiKey = v ? await encrypt(v) : undefined;
  }
  write(s);
  return getAuthView();
}

/** core に渡す認証情報。main の外（renderer）には出さない */
export async function getAuthCredentials(): Promise<AuthCredentials> {
  const s = read();
  return { mode: s.mode, oauthToken: await decrypt(s.oauthToken), apiKey: await decrypt(s.apiKey) };
}
