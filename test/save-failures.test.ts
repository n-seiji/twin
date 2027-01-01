import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TwinHome } from '../src/core/home';
import { appendChat, loadChat } from '../src/core/chat-store';
import {
  recordOwnerPriority,
  recordTwinPriority,
  storedPriorities,
  TICKET_PRIORITY_FILE,
} from '../src/core/ticket-priority';
import {
  getAuthCredentials,
  getAuthView,
  updateAuth,
  saveAgentAppKey,
  clearAgentAppKey,
} from '../src/main/secrets';

const auth = vi.hoisted(() => ({
  dir: '',
  available: true,
  encrypt: vi.fn(async () => Buffer.from('fake-cipher')),
}));
vi.mock('electron', () => ({
  app: { getPath: () => auth.dir },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => auth.available,
    encryptStringAsync: auth.encrypt,
  },
}));
vi.mock('../src/core/agent-identity', () => ({ assertPrivateKey: vi.fn() }));
let home: TwinHome;
const original =
  '{"mode":"subscription","agentAppKey":"previous","apiKey":"stored"}';
const file = () => home.file('auth.json');
const error = (code = 'ENOSPC') =>
  Object.assign(new Error('synthetic-private-value length=12345'), { code });
beforeEach(() => {
  auth.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-save-'));
  home = new TwinHome(auth.dir);
  home.ensure();
  fs.writeFileSync(file(), original, { mode: 0o600 });
  auth.available = true;
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(auth.dir, { recursive: true, force: true });
});
function partial() {
  const write = fs.writeFileSync;
  vi.spyOn(fs, 'writeFileSync').mockImplementationOnce((f) => {
    write(f, 'partial');
    throw error();
  });
  vi.spyOn(fs, 'appendFileSync').mockImplementationOnce((f) => {
    const fd = fs.openSync(f, 'a');
    fs.writeSync(fd, 'partial');
    fs.closeSync(fd);
    throw error();
  });
}
it.each(['mode', 'api', 'pem', 'clear'])(
  '認証 %s の途中失敗で内容や長さを出さず、元を保ち再試行できる',
  async (kind) => {
    const save = () =>
      kind === 'mode'
        ? updateAuth({ mode: 'apiKey' })
        : kind === 'api'
          ? updateAuth({ apiKey: 'fake-input' })
          : kind === 'pem'
            ? saveAgentAppKey('fake-pem')
            : clearAgentAppKey();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    partial();
    const failure = await save().catch((e) => String(e));
    expect.soft(failure).toContain('空き容量');
    expect
      .soft([failure, ...log.mock.calls].join())
      .not.toMatch(/synthetic|12345|fake-|stored|previous/);
    expect.soft(fs.readFileSync(file(), 'utf8') === original).toBe(true);
    vi.restoreAllMocks();
    await save();
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
    const saved = JSON.parse(fs.readFileSync(file(), 'utf8'));
    const cipher = Buffer.from('fake-cipher').toString('base64');
    expect(saved).toEqual({
      mode: kind === 'mode' ? 'apiKey' : 'subscription',
      apiKey: kind === 'api' ? cipher : 'stored',
      ...(kind === 'clear'
        ? {}
        : { agentAppKey: kind === 'pem' ? cipher : 'previous' }),
    });
  },
);
it('認証の旧設定が読めない時は上書きしない', async () => {
  vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
    throw error('EACCES');
  });
  await expect(updateAuth({ mode: 'apiKey' })).rejects.toThrow(/読/);
  expect(fs.readFileSync(file(), 'utf8') === original).toBe(true);
});
it('暗号化を使えないときと暗号化の例外を区別して内容を出さない', async () => {
  auth.available = false;
  await expect(updateAuth({ apiKey: 'fake' })).rejects.toThrow(
    'この環境では OS の暗号化が使えないため、秘密の値を保存できません',
  );
  auth.available = true;
  auth.encrypt.mockRejectedValueOnce(error('EIO'));
  await expect(updateAuth({ apiKey: 'fake' })).rejects.toThrow(/暗号化/);
  expect(fs.readFileSync(file(), 'utf8') === original).toBe(true);
});
it.each(['owner', 'twin'])(
  '優先度 %s の途中失敗で元の行を壊さず再試行できる',
  (kind) => {
    const id = 'me/app#1';
    const save = () =>
      kind === 'owner'
        ? recordOwnerPriority(home, id, { urgent: true, important: false })
        : recordTwinPriority(home, id, {
            urgent: true,
            important: false,
            reason: 'test',
          });
    recordTwinPriority(home, id, {
      urgent: false,
      important: false,
      reason: 'first',
    });
    const f = home.file(TICKET_PRIORITY_FILE);
    const before = fs.readFileSync(f, 'utf8');
    partial();
    expect.soft(save).toThrow(/空き容量/);
    expect.soft(fs.readFileSync(f, 'utf8')).toBe(before);
    vi.restoreAllMocks();
    save();
    expect(storedPriorities(home)[id]?.urgent).toBe(true);
    expect(home.readJsonl(TICKET_PRIORITY_FILE)).toHaveLength(2);
  },
);
it('会話の途中失敗でも古い会話を守り、再試行で一組だけ残す', () => {
  const question = { role: 'user' as const, at: 'a', text: '質問' };
  const reply = { role: 'assistant' as const, at: 'b', text: '答え' };
  appendChat(home, [reply]);
  const f = home.file('chat.jsonl');
  const before = fs.readFileSync(f, 'utf8');
  partial();
  expect.soft(() => appendChat(home, [question, reply])).toThrow(/空き容量/);
  expect.soft(fs.readFileSync(f, 'utf8')).toBe(before);
  vi.restoreAllMocks();
  appendChat(home, [question, reply]);
  expect(loadChat(home)).toEqual([reply, question, reply]);
});
it.each(['chat', 'priority'])(
  '既存の %s が読めなければ上書きしない',
  (kind) => {
    const save = () =>
      kind === 'chat'
        ? appendChat(home, [{ role: 'user', at: 'a', text: '質問' }])
        : recordOwnerPriority(home, 'me/app#1', {
            urgent: true,
            important: false,
          });
    save();
    const f = home.file(kind === 'chat' ? 'chat.jsonl' : TICKET_PRIORITY_FILE);
    const before = fs.readFileSync(f, 'utf8');
    vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
      throw error('EACCES');
    });
    expect.soft(save).toThrow(/読/);
    expect(fs.readFileSync(f, 'utf8')).toBe(before);
  },
);
it('認証ファイルの入れ替えに失敗しても例外の本文を渡さない', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
    throw error('EIO');
  });
  const failure = await updateAuth({ mode: 'apiKey' }).catch((e) => String(e));
  expect(failure).toContain('EIO');
  expect([failure, ...log.mock.calls].join()).not.toMatch(
    /synthetic|12345|fake-|stored|previous/,
  );
  expect(fs.readFileSync(file(), 'utf8')).toBe(original);
});
it('暗号化の利用確認の例外も本文を渡さない', async () => {
  const { safeStorage } = await import('electron');
  vi.spyOn(safeStorage, 'isAsyncEncryptionAvailable').mockRejectedValueOnce(
    error(),
  );
  await expect(updateAuth({ apiKey: 'x' })).rejects.toThrow('暗号化');
  expect(fs.readFileSync(file(), 'utf8')).toBe(original);
});
it('本人の優先度の確認に失敗しても分身の値で上書きしない', () => {
  const id = 'me/app#1';
  recordOwnerPriority(home, id, { urgent: true, important: false });
  vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
    throw error('EACCES');
  });
  expect(() =>
    recordTwinPriority(home, id, {
      urgent: false,
      important: true,
      reason: 'test',
    }),
  ).toThrow(/読/);
  expect(storedPriorities(home)[id]?.by).toBe('owner');
});
it('会話を短くする時に失敗しても質問と回答を重ねて残さない', () => {
  const old = Array.from({ length: 400 }, (_, i) => ({
    role: 'user' as const,
    at: String(i),
    text: '前の会話',
  }));
  appendChat(home, old);
  const pair = [
    { role: 'user' as const, at: 'q', text: '質問' },
    { role: 'assistant' as const, at: 'r', text: '答え' },
  ];
  vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
    throw error();
  });
  expect(() => appendChat(home, pair)).toThrow(/質問.*空き容量/);
  expect(loadChat(home, 500)).toEqual(old);
  appendChat(home, pair);
  expect(loadChat(home, 500)).toEqual([...old.slice(-198), ...pair]);
});

it('空の設定は未作成として保存する', async () => {
  fs.writeFileSync(file(), '');
  await updateAuth({ mode: 'apiKey' });
  expect(fs.existsSync(file() + '.broken')).toBe(false);
});
it('壊れた設定は直近の一つだけを本人用に退避し、中身を見せずに再入力を促す', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const broken of ['{', '{"apiKey":"synthetic-private-value']) {
    fs.writeFileSync(file(), broken);
    const before = await getAuthView();
    const after = await updateAuth({ mode: 'apiKey' });
    for (const v of [before, after])
      expect(JSON.stringify(v)).toMatch(/API キー.*秘密鍵.*入れ直/);
    expect(JSON.stringify([before, after, log.mock.calls])).not.toMatch(
      /synthetic|position|length/,
    );
    expect(fs.readFileSync(file() + '.broken', 'utf8')).toBe(broken);
    expect(fs.statSync(file() + '.broken').mode & 0o777).toBe(0o600);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({
      mode: 'apiKey',
    });
  }
  expect(
    fs.readdirSync(auth.dir).filter((n) => n.startsWith('auth.')),
  ).toHaveLength(2);
});
it('退避失敗なら元を保ち、内容を出さない', async () => {
  fs.writeFileSync(file(), '{');
  partial();
  await expect(updateAuth({ mode: 'apiKey' })).rejects.toThrow(
    /退避.*空き容量/,
  );
  expect(fs.readFileSync(file(), 'utf8')).toBe('{');
});
it('確認の例外でも切り替えと鍵の削除は通す', async () => {
  await updateAuth({ mode: 'apiKey' });
  const { safeStorage } = await import('electron');
  vi.spyOn(safeStorage, 'isAsyncEncryptionAvailable').mockRejectedValue(
    error(),
  );
  expect(await getAuthView()).toMatchObject({
    hasAgentAppKey: true,
    encryptionAvailable: false,
    warning: expect.stringContaining('キーチェーン'),
  });
  expect(await updateAuth({ mode: 'subscription' })).toMatchObject({
    mode: 'subscription',
    hasApiKey: true,
  });
  await clearAgentAppKey();
  await expect(getAuthCredentials()).resolves.toMatchObject({
    mode: 'subscription',
    apiKey: undefined,
  });
  await updateAuth({ apiKey: '' });
  expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({
    mode: 'subscription',
  });
});
it('サブスクリプションでは API キーだけを復号対象から外す', async () => {
  await clearAgentAppKey();
  const { safeStorage } = await import('electron');
  const check = vi
    .spyOn(safeStorage, 'isAsyncEncryptionAvailable')
    .mockRejectedValue(error());
  await getAuthCredentials();
  expect(check).not.toHaveBeenCalled();
  await expect(saveAgentAppKey('pem')).rejects.toThrow(/キーチェーン/);
  fs.writeFileSync(file(), original);
  await expect(getAuthCredentials()).rejects.toThrow(/キーチェーン/);
  fs.writeFileSync(
    file(),
    JSON.stringify({ mode: 'apiKey', apiKey: 'stored' }),
  );
  await expect(getAuthCredentials()).rejects.toThrow(/キーチェーン/);
});
it('同時の変更が互いを消さず、秘密の値を返さない', async () => {
  fs.writeFileSync(file(), '{}');
  const views = await Promise.all([
    updateAuth({ apiKey: 'synthetic-api' }),
    saveAgentAppKey('synthetic-pem'),
    updateAuth({ mode: 'apiKey' }),
  ]);
  expect(JSON.stringify(views)).not.toContain('synthetic');
  expect(await getAuthView()).toMatchObject({
    mode: 'apiKey',
    hasApiKey: true,
    hasAgentAppKey: true,
  });
});
it('上限以下では壊れた行と未知の行もそのまま残す', () => {
  const f = home.file('chat.jsonl');
  const raw = '{"text":\n{"role":"future"}';
  fs.writeFileSync(f, raw);
  const q = { role: 'user' as const, text: '質問', at: 'a' };
  appendChat(home, [q]);
  expect(fs.readFileSync(f, 'utf8')).toBe(
    raw + '\n' + JSON.stringify(q) + '\n',
  );
});
