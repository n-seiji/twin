import { describe, expect, it } from 'vitest';
import {
  blockedDetails,
  blockedEscalation,
  disagreementEscalation,
  maxTurnsEscalation,
  reviewerEscalation,
  uncertainEscalation,
  wontdoEscalation,
} from '../src/core/escalation-fallbacks';
import type { StageOutput } from '../src/core/prompts';
import { describeBlocked } from '../src/shared/blocked';

const out = (o: Partial<StageOutput> = {}): StageOutput => ({
  summary_markdown: 'README に 1 行足した',
  outcome: 'advance',
  ...o,
});
const curl = {
  kind: 'external_send' as const,
  reason: '外部への送信は本人の確認が必要です',
  command:
    'Bash curl -sL https://raw.githubusercontent.com/jdx/mise/main/registry/entire.toml | grep -n entire',
};

describe('describeBlocked', () => {
  it('Bash は最初のコマンド名と、URL があればそのホストを挙げる', () => {
    expect(describeBlocked(curl.command, 'external_send')).toBe(
      '`curl` で raw.githubusercontent.com にアクセスしようとしました',
    );
  });
  it('cd や環境変数や sudo を飛ばして、実際のコマンドを挙げる', () => {
    expect(
      describeBlocked(
        'Bash cd /tmp && FOO=1 sudo curl https://example.com/x',
        'external_send',
      ),
    ).toBe('`curl` で example.com にアクセスしようとしました');
  });
  it('複数のコマンドをつないでいるときは、URL に触れるコマンドの名前を挙げる', () => {
    expect(
      describeBlocked(
        'Bash mise registry entire && curl -sL https://raw.githubusercontent.com/x | grep y',
        'external_send',
      ),
    ).toBe('`curl` で raw.githubusercontent.com にアクセスしようとしました');
  });
  it('URL が無ければ、コマンド名と操作の種類だけ', () => {
    expect(describeBlocked('Bash gh pr create --draft', 'open_pr')).toBe(
      '`gh` で PR を作ろうとしました',
    );
  });
  it('MCP は外部サービスの名前を挙げ、Bash 以外はコマンド名を出さない', () => {
    expect(describeBlocked('mcp__slack__post {"a":1}', 'external_send')).toBe(
      '外部サービス「slack」を使って、外部に送信しようとしました',
    );
    expect(describeBlocked('Write /x', 'data_deletion')).toBe(
      'データを削除しようとしました',
    );
  });
});

describe('blockedEscalation', () => {
  const e = blockedEscalation('review', curl, out());
  const text = JSON.stringify(e);

  it('止めた操作を平易に説明し、内部の事情と円数字と種類名の繰り返しを出さない', () => {
    expect(e.background).toContain(
      '`curl` で raw.githubusercontent.com にアクセスしようとしました',
    );
    expect(text).not.toContain('理由の説明は返っていない');
    expect(text).not.toMatch(/[①-⑥]/);
    expect(e.background).toContain('レビューの作業中');
    expect(e.background.match(/外部への送信/g) ?? []).toHaveLength(0);
    expect(e.background).not.toContain('git push');
  });

  it('質問は具体的で、選択肢は操作の扱いを表す。分身が実行すると誤解させない', () => {
    expect(e.question).not.toContain('実行してよいですか');
    expect(e.options.map((o) => o.label)).toEqual([
      'この操作なしで続けさせる',
      '自分で実行してから続けさせる',
      '方針を書いて指示する',
    ]);
    expect(e.options[0]?.consequence).toBe(
      '分身はこの操作をせずに続きから進めます。',
    );
    expect(e.options[1]?.consequence).toContain('分身は実行しません');
    expect(e.options[1]?.consequence).toContain(
      'ここで答えると続きから進めます',
    );
  });

  it('ステージの出力が advance なら「この操作なし」を勧め、そうでなければ勧めない理由を書く', () => {
    expect(e.recommended).toBe(1);
    expect(e.recommended_reason).toContain('この操作を除いて');
    const back = blockedEscalation('review', curl, out({ outcome: 'back' }));
    expect(back.recommended).toBeUndefined();
    expect(back.recommended_reason?.trim()).not.toBe('');
  });

  it('詳細（折りたたむ側）の見出しは 1 文の説明で、本文はコマンドそのまま', () => {
    expect(blockedDetails(curl)).toEqual({
      summary: '`curl` で raw.githubusercontent.com にアクセスしようとしました',
      body: curl.command,
    });
  });
});

describe('どのフォールバックも、勧める案とその理由か、勧めない理由を持つ', () => {
  const decision = {
    chosen: 'A',
    rationale: '簡単',
    alternatives: [{ option: 'B', why_not: '重い' }],
    confidence: 'low' as const,
    reversible: false,
  };
  const all = {
    blocked: blockedEscalation('implementation', curl, out()),
    uncertain: uncertainEscalation('selection', out({ decision })),
    uncertainNoDecision: uncertainEscalation('selection', out()),
    wontdo: wontdoEscalation('problem', out()),
    maxTurns: maxTurnsEscalation('implementation', 60),
    disagreement: disagreementEscalation('review', 3, '指摘'),
    reviewer: reviewerEscalation('review', '指摘'),
  };
  for (const [name, e] of Object.entries(all))
    it(name, () => {
      expect(e.recommended_reason?.trim()).toBeTruthy();
      expect(e.headline.trim()).toBeTruthy();
      expect([...e.headline].length).toBeLessThanOrEqual(30);
      expect(e.headline).not.toContain('\n');
      expect(JSON.stringify(e)).not.toMatch(/[①-⑥]/);
      expect(JSON.stringify(e)).not.toContain('理由の説明は返っていない');
    });
});
