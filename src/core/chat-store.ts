import { replaceFile, saveFile } from './atomic-file';
import { CHAT_TURN_MAX_CHARS, type ChatMessage } from '../shared/chat';
import type { ChatProposal } from '../shared/route-change';
import { KIND_ID } from '../shared/definitions';
import { STAGE_LABEL } from '../shared/types';
import { parseJsonl, type TwinHome } from './home';
import { redact } from './redact';

/**
 * 「分身に聞く」の会話の保存。TWIN_HOME の chat.jsonl に 1 行 1 件で足していく。
 * 秘密の値は伏せてから書く。ファイルが MAX_STORED を超えたら、新しい MAX_STORED / 2 件に絞って書き直す
 * （足すだけだと際限なく大きくなるため。会話は GitHub の記録ではなく、画面を開き直したときの見直し用）。
 * ただし、待っているカード（pending）は古くても捨てない（本人がまだ押せるカードで、適用のあとに記録を更新できなくなるため）
 */

const FILE = 'chat.jsonl';
export const CHAT_MAX_STORED = 400;
export const CHAT_LOAD_MESSAGES = 100;

const isStages = (v: unknown): boolean =>
  Array.isArray(v) &&
  v.every((s) => typeof s === 'string' && Object.hasOwn(STAGE_LABEL, s));

const AUTONOMIES = ['assist', 'supervised', 'dark'];
const STATUSES = ['pending', 'applied', 'cancelled', 'failed'];

const isProposal = (p: unknown): p is ChatProposal => {
  const r = p as Partial<ChatProposal> | null;
  return (
    !!r &&
    typeof r.id === 'string' &&
    typeof r.repo === 'string' &&
    typeof r.baseBranch === 'string' &&
    AUTONOMIES.includes(r.autonomy as never) &&
    typeof r.kind === 'string' &&
    KIND_ID.test(r.kind) &&
    isStages(r.before) &&
    isStages(r.after) &&
    STATUSES.includes(r.status as string)
  );
};

const isMessage = (m: unknown): m is ChatMessage => {
  const r = m as Partial<ChatMessage> | null;
  return (
    !!r &&
    (r.role === 'user' || r.role === 'assistant') &&
    typeof r.text === 'string' &&
    typeof r.at === 'string'
  );
};

/** 保存した行を読む。カードの形が壊れていれば、カードだけ捨てて、文は残す */
const messagesFrom = (text: string): ChatMessage[] =>
  parseJsonl<unknown>(text)
    .filter(isMessage)
    .map((m) => {
      const { proposal, ...rest } = m;
      return isProposal(proposal) ? { ...rest, proposal } : rest;
    });

const serialize = (m: ChatMessage): ChatMessage => ({
  role: m.role,
  text: redact([...m.text].slice(0, CHAT_TURN_MAX_CHARS).join('')),
  at: m.at,
  ...(m.proposal
    ? {
        proposal: {
          ...m.proposal,
          ...(m.proposal.reason ? { reason: redact(m.proposal.reason) } : {}),
        },
      }
    : {}),
});

const writeAll = (
  home: TwinHome,
  messages: ChatMessage[],
  before = '',
): void => {
  replaceFile(
    home.file(FILE),
    before +
      (before && !before.endsWith('\n') ? '\n' : '') +
      messages.map((m) => JSON.stringify(m)).join('\n') +
      '\n',
    { create: true },
  );
};

export function loadChat(
  home: TwinHome,
  limit: number = CHAT_LOAD_MESSAGES,
): ChatMessage[] {
  return messagesFrom(home.readRecords(FILE, false)).slice(-limit);
}

export function appendChat(home: TwinHome, messages: ChatMessage[]): void {
  const before = home.readRecords(
    FILE,
    true,
    '今回の質問と回答を保存できませんでした。',
  );
  saveFile(
    '今回の質問と回答',
    () => {
      const added = messages.map(serialize);
      const all = [...messagesFrom(before), ...added];
      if (all.length <= CHAT_MAX_STORED) return writeAll(home, added, before);
      const keep = all.length - Math.floor(CHAT_MAX_STORED / 2);
      writeAll(
        home,
        all
          .filter((m, i) => i >= keep || m.proposal?.status === 'pending')
          .map(serialize),
      );
    },
    { file: home.file(FILE), impact: '' },
  );
}

/** 保存した会話の中のカード。id は本体が付けたもの（画面から来た値は、ここで探すだけで、信じない） */
export function findProposal(
  home: TwinHome,
  id: string,
): ChatProposal | undefined {
  return messagesFrom(home.readRecords(FILE, true)).find(
    (m) => m.proposal?.id === id,
  )?.proposal;
}

/** カードの状態を書き換える（会話の文は変えない）。見つからなければ投げる */
export function updateProposal(
  home: TwinHome,
  id: string,
  patch: Pick<ChatProposal, 'status'> &
    Partial<Pick<ChatProposal, 'commitUrl' | 'reason'>>,
): ChatProposal {
  const all = messagesFrom(home.readRecords(FILE, true));
  let updated: ChatProposal | undefined;
  const next = all.map((m) => {
    if (m.proposal?.id !== id) return m;
    const { commitUrl: _c, reason: _r, ...base } = m.proposal;
    updated = { ...base, ...patch };
    return { ...m, proposal: updated };
  });
  if (!updated) throw new Error('この提案は会話に残っていません');
  saveFile(
    '手順の変更カードの状態',
    () => writeAll(home, next.map(serialize)),
    { file: home.file(FILE), impact: '保存済みのカードは変更されていません。' },
  );
  return updated;
}
