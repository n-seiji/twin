import { describe, expect, it } from 'vitest';
import { escalationComment, type Escalation } from '../src/core/prompts';
import {
  answerText,
  blockedSentence,
  needsFreeText,
  submitLabel,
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

  it('折りたたんだ詳細は止めた操作として読み戻し、背景や選択肢には混ざらない', () => {
    const body = escalationComment('e-3', 'merge_to_base', full, {
      summary: '`git` でベースブランチに push しようとしました',
      body: 'Bash git push origin main',
    });
    expect(body).toContain('<details>');
    const r = parseEscalation(body);
    expect(r.blocked).toEqual({
      summary: '`git` でベースブランチに push しようとしました',
      command: 'Bash git push origin main',
    });
    expect(JSON.stringify({ ...r, blocked: undefined })).not.toContain(
      'git push',
    );
  });

  it('詳細が無ければ blocked は無い', () => {
    expect(
      parseEscalation(escalationComment('e-3', 'agent', full)).blocked,
    ).toBeUndefined();
  });

  it('コマンドの中の </details> や <!-- は、書くときのエスケープを戻して元の文字に読み戻す', () => {
    const command =
      'Bash echo "</details> <!-- x --> <details>"\ncat <<EOF\n~~~~\nEOF';
    const r = parseEscalation(
      escalationComment('e-3', 'agent', full, {
        summary: '要約',
        body: command,
      }),
    );
    expect(r.blocked?.command).toBe(command);
    expect(r.question).toBe('どちらで進めますか？');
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

describe('blockedSentence', () => {
  it('新しい形式の詳細の見出しは、そのまま 1 文の説明として使う', () => {
    expect(
      blockedSentence(
        {
          summary: '`curl` で example.com にアクセスしようとしました',
          command: 'Bash curl https://example.com',
        },
        'external_send',
      ),
    ).toBe('`curl` で example.com にアクセスしようとしました');
  });

  it('古い形式（見出しがコマンドの詳細）は、コマンドと種類から説明を作り直す', () => {
    expect(
      blockedSentence(
        {
          summary: '止めた操作の詳細（コマンド）',
          command: 'Bash curl -sL https://raw.githubusercontent.com/x',
        },
        'external_send',
      ),
    ).toBe('`curl` で raw.githubusercontent.com にアクセスしようとしました');
  });
});

describe('答え方', () => {
  const opt = (number: number, text: string) => ({
    number,
    text,
    consequence: '',
    recommended: false,
  });

  it('選んだ選択肢の行に、補足を続けて 1 つの返答にする', () => {
    expect(answerText(opt(2, '自分で実行してから続けさせる'), '')).toBe(
      '2. 自分で実行してから続けさせる',
    );
    expect(
      answerText(opt(2, '自分で実行してから続けさせる'), ' 今夜やります '),
    ).toBe('2. 自分で実行してから続けさせる\n今夜やります');
    expect(answerText(undefined, ' こう進めて ')).toBe('こう進めて');
  });

  it('ボタンの名前は、選んだものか、方針を書いたかを映す', () => {
    expect(submitLabel(opt(1, 'A'), '')).toBe('1 を選んで送る');
    expect(submitLabel(opt(3, 'B'), 'メモ')).toBe('3 を選んで送る');
    expect(submitLabel(undefined, '方針')).toBe('方針を送る');
    expect(submitLabel(undefined, '  ')).toBe('選んで送る');
  });

  it('「方針を書いて指示する」を選んだときは、書かないと送れない', () => {
    expect(needsFreeText(opt(3, '方針を書いて指示する'))).toBe(true);
    expect(needsFreeText(opt(3, '方針を指示する（返信に書く）'))).toBe(true);
    expect(needsFreeText(opt(1, 'この操作なしで続けさせる'))).toBe(false);
  });
});
