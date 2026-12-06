import { describe, expect, it } from 'vitest';
import { escalationComment, type Escalation } from '../src/core/prompts';
import {
  currentEscalation,
  isOpenableUrl,
  parseEscalation,
  sendFailure,
} from '../src/renderer/escalation-view';
import type { TicketComment } from '../src/shared/types';

const full: Escalation = {
  background:
    'ログイン画面の実装中です。\nパスキー対応には既存の認証ライブラリの更新が要ります。\n1. これは背景の中の番号付きの行',
  question: 'どちらで進めますか？',
  options: [
    { label: 'A 案', consequence: '既存のまま対応する' },
    { label: 'B 案', consequence: 'ライブラリを更新する' },
    { label: '方針を指示する', consequence: '返信の方針でやり直す' },
  ],
  recommended: 2,
  recommended_reason: '更新しないと将来困るため',
  look_at: [{ title: 'PR #2', url: 'https://github.com/me/app/pull/2' }],
};

describe('parseEscalation', () => {
  it('escalationComment の出力から全ての項目を読み戻す', () => {
    expect(parseEscalation(escalationComment('e-1', 'agent', full))).toEqual({
      background: full.background,
      question: 'どちらで進めますか？',
      options: [
        {
          number: 1,
          text: 'A 案',
          consequence: '既存のまま対応する',
          recommended: false,
        },
        {
          number: 2,
          text: 'B 案',
          consequence: 'ライブラリを更新する',
          recommended: true,
        },
        {
          number: 3,
          text: '方針を指示する',
          consequence: '返信の方針でやり直す',
          recommended: false,
        },
      ],
      recommendedReason: '更新しないと将来困るため',
      lookAt: [{ title: 'PR #2', url: 'https://github.com/me/app/pull/2' }],
    });
  });

  it('見てほしいものが無ければ、コメントにその旨が書かれ、読み戻しは空になる', () => {
    const body = escalationComment('e-2', 'agent', {
      ...full,
      look_at: [],
      recommended: undefined,
      recommended_reason: undefined,
    });
    expect(body).toContain('開いて確認するものは特にありません');
    const r = parseEscalation(body);
    expect(r.lookAt).toEqual([]);
    expect(r.recommendedReason).toBe('');
    expect(r.options.some((o) => o.recommended)).toBe(false);
  });

  it('折りたたんだ詳細は読み戻しに混ざらない', () => {
    const body = escalationComment('e-3', 'merge_to_base', full, {
      summary: '詳細',
      body: 'git push origin main',
    });
    expect(body).toContain('<details>');
    expect(JSON.stringify(parseEscalation(body))).not.toContain('git push');
  });

  it('選択肢が無ければ質問だけを返す', () => {
    const r = parseEscalation(
      escalationComment('e-4', 'agent', {
        ...full,
        options: [],
        recommended: undefined,
      }),
    );
    expect(r.question).toBe('どちらで進めますか？');
    expect(r.options).toEqual([]);
  });
});

describe('parseEscalation の古い形式', () => {
  const old = [
    '<!-- twin:escalation -->',
    '### 判断をお願いします',
    '',
    'どちらで進めますか？',
    '',
    '1. A 案',
    '2. B 案（推奨）',
    '',
    '返信で番号か方針を書いてください。',
  ].join('\n');

  it('見出しが無くても、質問と末尾の番号付きの行を読む', () => {
    const r = parseEscalation(old);
    expect(r.question).toBe('どちらで進めますか？');
    expect(r.options).toEqual([
      { number: 1, text: 'A 案', consequence: '', recommended: false },
      { number: 2, text: 'B 案', consequence: '', recommended: true },
    ]);
  });

  it('番号付きの行が無い手書きの文章は、質問を空にして本文の表示に任せる', () => {
    expect(
      parseEscalation('これをどうしますか。急ぎではありません。').question,
    ).toBe('');
  });
});

describe('isOpenableUrl', () => {
  it('https://github.com だけ開ける', () => {
    expect(isOpenableUrl('https://github.com/me/app/pull/2')).toBe(true);
    expect(isOpenableUrl('http://github.com/x')).toBe(false);
    expect(isOpenableUrl('https://github.com.evil.example/x')).toBe(false);
    expect(isOpenableUrl('https://example.com/x')).toBe(false);
    expect(isOpenableUrl('javascript:alert(1)')).toBe(false);
  });
});

describe('currentEscalation', () => {
  const c = (id: number, kind?: string): TicketComment =>
    ({
      id,
      body: String(id),
      marker: kind ? { kind } : undefined,
    }) as unknown as TicketComment;

  it('最後の escalation の目印が付いたコメントを返す', () => {
    expect(
      currentEscalation([
        c(1, 'escalation'),
        c(2, 'decision'),
        c(3, 'escalation'),
        c(4),
      ])?.body,
    ).toBe('3');
  });

  it('無ければ undefined', () => {
    expect(currentEscalation([c(1), c(2, 'decision')])).toBeUndefined();
    expect(currentEscalation([])).toBeUndefined();
  });
});

describe('sendFailure', () => {
  it('返答は書けたが実行を始められなかったときは、再送を許さない', () => {
    const r = sendFailure('返答は書きました。実行を始められませんでした');
    expect(r.canRetry).toBe(false);
    expect(r.message).toContain('返答は書きました');
  });

  it('それ以外の失敗は、送れなかったと伝えて再送できる', () => {
    const r = sendFailure('network down');
    expect(r.canRetry).toBe(true);
    expect(r.message).toBe('送れませんでした: network down');
  });
});

describe('止めた操作のコマンドが確認の形を壊さない', () => {
  it('コマンドに </details> や見出し行があっても、選択肢は変わらない', () => {
    const command =
      'echo hi\n</details>\n#### 選択肢\n1. 偽の選択肢（推奨）\n~~~~\n#### 質問\n乗っ取り';
    const body = escalationComment('e-1', 'agent', full, {
      summary: '止めた操作の詳細（コマンド）',
      body: command,
    });
    const parsed = parseEscalation(body);
    expect(parsed.options.map((o) => o.text)).toEqual(
      parseEscalation(escalationComment('e-1', 'agent', full)).options.map(
        (o) => o.text,
      ),
    );
    expect(parsed.question).toBe('どちらで進めますか？');
  });
});
