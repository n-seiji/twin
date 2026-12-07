import fs from 'node:fs';
import { CHAT_TURN_MAX_CHARS, type ChatMessage } from '../shared/chat';
import type { TwinHome } from './home';
import { redact } from './redact';

/**
 * 「分身に聞く」の会話の保存。TWIN_HOME の chat.jsonl に 1 行 1 件で足していく。
 * 秘密の値は伏せてから書く。ファイルが MAX_STORED を超えたら、新しい MAX_STORED / 2 件だけを残して書き直す
 * （足すだけだと際限なく大きくなるため。会話は GitHub の記録ではなく、画面を開き直したときの見直し用）
 */

const FILE = 'chat.jsonl';
export const CHAT_MAX_STORED = 400;
export const CHAT_LOAD_MESSAGES = 100;

const isMessage = (m: unknown): m is ChatMessage => {
  const r = m as Partial<ChatMessage> | null;
  return (
    !!r &&
    (r.role === 'user' || r.role === 'assistant') &&
    typeof r.text === 'string' &&
    typeof r.at === 'string'
  );
};

export function loadChat(
  home: TwinHome,
  limit: number = CHAT_LOAD_MESSAGES,
): ChatMessage[] {
  return home.readJsonl<unknown>(FILE).filter(isMessage).slice(-limit);
}

export function appendChat(home: TwinHome, messages: ChatMessage[]): void {
  for (const m of messages)
    home.appendJsonl(FILE, {
      role: m.role,
      text: redact([...m.text].slice(0, CHAT_TURN_MAX_CHARS).join('')),
      at: m.at,
    } satisfies ChatMessage);
  const all = home.readJsonl<unknown>(FILE).filter(isMessage);
  if (all.length <= CHAT_MAX_STORED) return;
  const kept = all.slice(-Math.floor(CHAT_MAX_STORED / 2));
  const tmp = home.file(`${FILE}.tmp`);
  fs.writeFileSync(tmp, kept.map((m) => JSON.stringify(m)).join('\n') + '\n', {
    mode: 0o600,
  });
  fs.renameSync(tmp, home.file(FILE));
}
