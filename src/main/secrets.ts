import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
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

function read(): StoredSettings {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(settingsPath(), 'utf8'),
    ) as Partial<StoredSettings>;
    return {
      mode: parsed.mode === 'apiKey' ? 'apiKey' : 'subscription',
      apiKey: parsed.apiKey,
      agentAppKey: parsed.agentAppKey,
    };
  } catch {
    return { mode: 'subscription' };
  }
}

function write(settings: StoredSettings): void {
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2), {
    mode: 0o600,
  });
}

async function encrypt(value: string): Promise<string> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error(
      'この環境では OS の暗号化が使えないため、秘密の値を保存できません',
    );
  }
  return (await safeStorage.encryptStringAsync(value)).toString('base64');
}

async function decrypt(value: string | undefined): Promise<string | undefined> {
  if (!value || !(await safeStorage.isAsyncEncryptionAvailable()))
    return undefined;
  try {
    return (await safeStorage.decryptStringAsync(Buffer.from(value, 'base64')))
      .result;
  } catch {
    return undefined;
  }
}

export async function getAuthView(): Promise<AuthSettingsView> {
  const s = read();
  return {
    mode: s.mode,
    hasApiKey: Boolean(s.apiKey),
    hasAgentAppKey: Boolean(s.agentAppKey),
    encryptionAvailable: await safeStorage.isAsyncEncryptionAvailable(),
  };
}

export async function updateAuth(
  update: AuthSettingsUpdate,
): Promise<AuthSettingsView> {
  const s = read();
  if (update.mode) s.mode = update.mode;
  if (update.apiKey !== undefined) {
    const v = update.apiKey.trim();
    s.apiKey = v ? await encrypt(v) : undefined;
  }
  write(s);
  return getAuthView();
}

/** 秘密鍵として読めることを確かめてから、暗号化して保存する（読めない鍵は保存しない） */
export async function saveAgentAppKey(pem: string): Promise<AuthSettingsView> {
  assertPrivateKey(pem);
  const s = read();
  s.agentAppKey = await encrypt(pem);
  write(s);
  return getAuthView();
}

export async function clearAgentAppKey(): Promise<AuthSettingsView> {
  const s = read();
  s.agentAppKey = undefined;
  write(s);
  return getAuthView();
}

/** core に渡す認証情報。main の外（renderer）には出さない */
export async function getAuthCredentials(): Promise<AuthCredentials> {
  const s = read();
  return {
    mode: s.mode,
    apiKey: await decrypt(s.apiKey),
    agentAppKey: await decrypt(s.agentAppKey),
  };
}
