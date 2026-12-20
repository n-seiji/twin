import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHAT_TURN_MAX_CHARS, type ChatMessage } from '../src/shared/chat';
import {
  appendChat,
  CHAT_MAX_STORED,
  findProposal,
  loadChat,
  updateProposal,
} from '../src/core/chat-store';
import { TwinHome } from '../src/core/home';

const home = () => {
  const h = new TwinHome(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-chat-')));
  h.ensure();
  return h;
};
const msg = (i: number, role: ChatMessage['role'] = 'user'): ChatMessage => ({
  role,
  text: `m${i}`,
  at: `2026-12-07T00:00:${String(i % 60).padStart(2, '0')}Z`,
});

describe('会話の保存', () => {
  it('足した順に読み戻せ、無ければ空', () => {
    const h = home();
    expect(loadChat(h)).toEqual([]);
    appendChat(h, [msg(1), msg(2, 'assistant')]);
    appendChat(h, [msg(3)]);
    expect(loadChat(h).map((m) => m.text)).toEqual(['m1', 'm2', 'm3']);
  });

  it('読み戻すのは新しい側の limit 件だけ', () => {
    const h = home();
    appendChat(
      h,
      Array.from({ length: 10 }, (_, i) => msg(i)),
    );
    expect(loadChat(h, 3).map((m) => m.text)).toEqual(['m7', 'm8', 'm9']);
  });

  it('秘密の値は伏せて保存し、長すぎる文は切る。ファイルは本人だけが読める', () => {
    const h = home();
    appendChat(h, [
      {
        role: 'assistant',
        text: 'token ghp_abcdefghijklmnopqrstuvwxyz0123',
        at: 'a',
      },
      { role: 'user', text: 'あ'.repeat(CHAT_TURN_MAX_CHARS + 50), at: 'b' },
    ]);
    const [a, b] = loadChat(h);
    expect(a?.text).not.toContain('ghp_');
    expect([...(b?.text ?? '')]).toHaveLength(CHAT_TURN_MAX_CHARS);
    expect(fs.statSync(h.file('chat.jsonl')).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(h.file('chat.jsonl'), 'utf8')).not.toContain('ghp_');
  });

  it('上限を超えたら、新しい半分だけを残す（際限なく大きくならない）', () => {
    const h = home();
    appendChat(
      h,
      Array.from({ length: CHAT_MAX_STORED }, (_, i) => msg(i)),
    );
    expect(loadChat(h, 10_000)).toHaveLength(CHAT_MAX_STORED);
    appendChat(h, [msg(9999)]);
    const kept = loadChat(h, 10_000);
    expect(kept).toHaveLength(CHAT_MAX_STORED / 2);
    expect(kept.at(-1)?.text).toBe('m9999');
    expect(fs.existsSync(h.file('chat.jsonl.tmp'))).toBe(false);
  });

  it('壊れた行は読み飛ばす', () => {
    const h = home();
    appendChat(h, [msg(1)]);
    fs.appendFileSync(h.file('chat.jsonl'), 'not json\n{"role":"x"}\n');
    expect(loadChat(h)).toHaveLength(1);
  });

  describe('カード', () => {
    const card = (id: string, status: 'pending' | 'applied' = 'pending') => ({
      id,
      repo: 'me/app',
      kind: 'bug' as const,
      before: [
        'problem',
        'implementation',
        'review',
        'report',
        'done',
      ] as never,
      after: ['implementation', 'review', 'report', 'done'] as never,
      baseBranch: 'main',
      autonomy: 'supervised' as const,
      status,
    });

    it('上限を超えて古い側を削っても、待っているカードは残す（適用のあとに更新できなくなるため）', () => {
      const h = home();
      appendChat(h, [
        { ...msg(0, 'assistant'), proposal: card('p-pending') },
        { ...msg(1, 'assistant'), proposal: card('p-applied', 'applied') },
      ]);
      appendChat(
        h,
        Array.from({ length: CHAT_MAX_STORED + 10 }, (_, i) => msg(i + 2)),
      );
      expect(findProposal(h, 'p-pending')?.status).toBe('pending');
      // 待っていないカードは、ほかの古い文と同じく削られる
      expect(findProposal(h, 'p-applied')).toBeUndefined();
      expect(updateProposal(h, 'p-pending', { status: 'applied' }).status).toBe(
        'applied',
      );
    });

    it('ステージは Object.prototype のキーを受け付けない（toString、constructor、__proto__）', () => {
      for (const bad of [
        'toString',
        'constructor',
        '__proto__',
        'hasOwnProperty',
      ]) {
        const h = home();
        appendChat(h, [
          {
            ...msg(0, 'assistant'),
            proposal: { ...card('p1'), after: [bad] as never },
          },
        ]);
        expect(findProposal(h, 'p1')).toBeUndefined();
        // 文は残る
        expect(loadChat(h)).toHaveLength(1);
      }
    });

    it('ベースブランチと任せ方の無い（形が古い）カードは、カードとして読まない', () => {
      const h = home();
      const { baseBranch: _b, ...old } = card('p1');
      appendChat(h, [{ ...msg(0, 'assistant'), proposal: old as never }]);
      expect(findProposal(h, 'p1')).toBeUndefined();
    });
  });
});
