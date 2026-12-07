import { describe, expect, it } from 'vitest';
import {
  PERMIT_OPTION_TEXT,
  PERMIT_SUBMIT_LABEL,
  isPermitOption,
  permitKey,
  permitSignature,
  type PermitOffer,
} from '../src/shared/permit';
import {
  EMPTY_MEMORY,
  buildQueue,
  type AskOption,
  type QueueEntry,
} from '../src/renderer/consultation-queue';
import { checkSend } from '../src/renderer/consultation-send';
import { submitLabel } from '../src/renderer/escalation-view';
import type { TicketComment } from '../src/shared/types';
import { escalationComment } from '../src/core/prompts';
import { parseEscalation } from '../src/shared/escalation';
import { blockedEscalation } from '../src/core/escalation-fallbacks';
import type { BlockedItem } from '../src/core/blocked-decision';

const offer = (command: string, commentId = 10): PermitOffer => ({
  commentId,
  option: 1,
  calls: [
    {
      n: 1,
      tool: 'Bash',
      display: command,
      sha256: `sha-${command}`,
    },
  ],
});

const options: AskOption[] = [
  {
    number: 1,
    text: PERMIT_OPTION_TEXT,
    consequence: '1 回だけ実行します',
    recommended: false,
    needsInput: false,
  },
  {
    number: 2,
    text: 'この操作なしで続ける',
    consequence: '続けます',
    recommended: true,
    recommendedBy: 'twin',
    needsInput: false,
  },
  {
    number: 3,
    text: '方針を書いて指示する',
    consequence: '書く',
    recommended: false,
    needsInput: false,
  },
];

const entry = (n: number, p: PermitOffer): QueueEntry => ({
  ticket: {
    id: `me/app#${n}`,
    repo: 'me/app',
    number: n,
    title: `t${n}`,
    kind: 'feature',
    updatedAt: `2026-12-01T00:00:0${n}Z`,
  } as QueueEntry['ticket'],
  ask: { reason: 'external_send', options, blocked: permitSignature(p) },
});

describe('許可の画面の文言と答え方', () => {
  it('許可の選択肢を選んだときの送るボタンは「許可して続ける」', () => {
    const permit = { ...options[0]!, inputHint: undefined };
    expect(PERMIT_SUBMIT_LABEL).toBe('許可して続ける');
    expect(submitLabel(permit, '')).toBe('許可して続ける');
    expect(submitLabel({ ...options[1]!, inputHint: undefined }, '')).toBe(
      '2 を選んで送る',
    );
  });

  it('許可の選択肢かどうかは、文面で見分ける', () => {
    expect(isPermitOption(options[0]!)).toBe(true);
    expect(isPermitOption(options[1]!)).toBe(false);
  });
});

describe('ホームのまとめ: 違うコマンドは 1 回の操作で許可されない', () => {
  it('コマンドが違う 2 つの許可の相談は、別々の相談になる', () => {
    const queue = buildQueue(
      [
        entry(1, offer('curl -d a https://a.example.com')),
        entry(2, offer('curl -d b https://b.example.com')),
      ],
      EMPTY_MEMORY,
    );
    expect(queue).toHaveLength(2);
    expect(queue.every((c) => c.tickets.length === 1)).toBe(true);
  });

  it('入力が全く同じなら（確認のコメントの id が違っても）1 つにまとまる', () => {
    const queue = buildQueue(
      [
        entry(1, offer('curl -d a https://a.example.com', 10)),
        entry(2, offer('curl -d a https://a.example.com', 20)),
      ],
      EMPTY_MEMORY,
    );
    expect(queue).toHaveLength(1);
    expect(queue[0]!.tickets).toHaveLength(2);
  });

  it('同じコマンドでも、道具が違えばまとまらない', () => {
    const other = offer('x');
    other.calls[0]!.tool = 'mcp__mail__send_message';
    other.calls[0]!.sha256 = 'sha-x';
    const same = offer('x');
    expect(permitSignature(other)).not.toBe(permitSignature(same));
  });
});

describe('送る直前の確かめ（許可）', () => {
  const comment = (id: number): TicketComment => ({
    id,
    author: 'me',
    body: escalationComment(
      'e-1',
      'external_send',
      blockedEscalation(
        'implementation',
        [
          {
            op: {
              kind: 'external_send',
              reason: 'r',
              command: 'Bash curl -d a https://a.example.com',
            },
          } satisfies BlockedItem,
        ],
        { summary_markdown: 'x', outcome: 'advance' },
        true,
      ),
    ),
    url: 'u',
    createdAt: '2026-12-01T00:00:00Z',
    byTwin: true,
    marker: {
      kind: 'escalation',
      attrs: { id: 'e-1', reason: 'external_send' },
    },
    thumbsUp: 0,
    thumbsDown: 0,
  });
  const shownFrom = (c: TicketComment, p: PermitOffer) => {
    // 画面が見せた文面は、確認のコメントから読み戻したもの
    const opt = parseEscalation(c.body).options[0]!;
    return {
      number: 1,
      text: opt.text,
      consequence: opt.consequence,
      needsInput: false,
      permitKey: permitKey(p),
    };
  };

  it('読み直した確認の許可の中身が、見せたものと同じときだけ送る', () => {
    const c = comment(10);
    const p = offer('curl -d a https://a.example.com', 10);
    const fresh = { ticket: { needsHuman: true }, comments: [c], permit: p };
    expect(checkSend(10, shownFrom(c, p), fresh).ok).toBe(true);
  });

  it('読み直したときにコマンドが変わっていたら、送らない', () => {
    const c = comment(10);
    const shown = shownFrom(c, offer('curl -d a https://a.example.com', 10));
    const changed = offer('curl -d b https://b.example.com', 10);
    const r = checkSend(10, shown, {
      ticket: { needsHuman: true },
      comments: [c],
      permit: changed,
    });
    expect(r).toEqual({ ok: false, reason: expect.stringContaining('許可') });
  });

  it('読み直したときに許可の記録が無くなっていたら、送らない', () => {
    const c = comment(10);
    const shown = shownFrom(c, offer('curl -d a https://a.example.com', 10));
    const r = checkSend(10, shown, {
      ticket: { needsHuman: true },
      comments: [c],
    });
    expect(r.ok).toBe(false);
  });
});
