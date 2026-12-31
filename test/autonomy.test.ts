import { describe, expect, it } from 'vitest';
import os from 'node:os';
import {
  ALL_ESCALATIONS,
  decide,
  type EscalationKind,
} from '../src/core/guard';
import {
  AUTONOMY_OPTIONS,
  STOPPED_NOTE,
  STOPPED_OPERATIONS,
  afterCreateNote,
  autonomyMeaning,
} from '../src/renderer/autonomy';
import {
  PERMISSION_REASONS,
  type PermissionReason,
} from '../src/shared/ask-group';
import { KIND_WORDS } from '../src/shared/blocked';
import { STAGE_LABEL } from '../src/shared/types';

describe('autonomy の言い方', () => {
  it('選択肢は日本語の文で、モードの英語名を先頭に出さない', () => {
    expect(AUTONOMY_OPTIONS.map((o) => o.value)).toEqual([
      'assist',
      'supervised',
      'dark',
    ]);
    for (const o of AUTONOMY_OPTIONS)
      expect(o.label).not.toMatch(/^(assist|supervised|dark)/i);
    expect(AUTONOMY_OPTIONS.map((o) => o.label)).toEqual([
      'ブランチの中の作業まで任せる（PR は出さない）',
      'PR を出すまで任せる（マージの前に聞く）',
      'マージまで任せる（人が見るべきと判断したときだけ聞く）',
    ]);
  });

  it('「マージまで任せる」には、実験的であることの注意を添える（ほかの選択肢には添えない）', () => {
    const caveat = (v: string) =>
      AUTONOMY_OPTIONS.find((o) => o.value === v)?.caveat;
    expect(caveat('dark')).toContain('実験的');
    expect(caveat('assist')).toBeUndefined();
    expect(caveat('supervised')).toBeUndefined();
  });

  it('Issue を作ったあとに何が起きるかを、任せ方に合わせて書く', () => {
    expect(afterCreateNote('supervised')).toBe(
      '分身がすぐ着手し、PR を出し、マージの前にあなたに聞きます。報告だけの種類なら、報告を Issue にコメントします。',
    );
    expect(afterCreateNote('assist')).toContain(
      'PR は出さず、マージもしません',
    );
    expect(afterCreateNote('dark')).toContain(
      '人が見るべきと判断したときだけ、あなたに聞きます',
    );
  });
});

describe('任せ方の意味（段階の言葉で）', () => {
  it('PR を出すまで任せる場合は、再確認せずにマージする例外を開く前に知らせる', () => {
    expect(autonomyMeaning('supervised').heading).toBe(
      '詳しい条件（もう一度聞かずにマージする場合）',
    );
    expect(autonomyMeaning('dark').heading).toBe('詳しい条件');
    expect(autonomyMeaning('assist').heading).toBeUndefined();
  });

  it('どの任せ方も、聞く場所を段階の名前で言い、3 つとも違う文になる', () => {
    const text = (['assist', 'supervised', 'dark'] as const).map(
      (level) => autonomyMeaning(level).summary,
    );
    for (const summary of text) {
      expect(summary.split('。').filter(Boolean)).toHaveLength(2);
      expect(summary).not.toMatch(/コンフリクト|72 時間|WORKFLOW/);
    }
    expect(new Set(text).size).toBe(3);
    for (const t of text.slice(1))
      expect(t).toContain(`「${STAGE_LABEL.report}」`);
    expect(text[0]).toContain('PR は出さず');
    expect(text[1]).toContain('マージするか');
    expect(text[2]).toContain('聞かずに');
    expect(text[2]).toContain('AI レビュアー');
  });
});

describe('分身が止めて、あなたに聞く操作', () => {
  it('許可の種類の定数から、PR を出す前（任せ方で変わる）を除いたものと一致する', () => {
    expect(STOPPED_OPERATIONS.map((a) => a.reason)).toEqual(
      PERMISSION_REASONS.filter((r) => r !== 'open_pr'),
    );
  });

  it('どれも言い方を持ち、許可の相談の見出しと同じ言い方の元（KIND_WORDS）に項目がある', () => {
    for (const a of STOPPED_OPERATIONS) {
      expect(a.label).not.toBe('');
      expect(KIND_WORDS[a.reason]).toBeTruthy();
    }
  });

  it('ベースブランチへの操作は、push と、分身自身による PR のマージの両方を言う', () => {
    const merge = STOPPED_OPERATIONS.find((a) => a.reason === 'merge_to_base');
    expect(merge?.label).toBe(
      'ベースブランチへの push と、分身自身による PR のマージ',
    );
  });

  it('完全な防御ではないことを、短く言う', () => {
    expect(STOPPED_NOTE).toContain('全部を防げるわけではありません');
  });
});

/** 種類ごとの、よくある操作の例。定数に種類が増えたら、ここに足さないと型検査が落ちる */
const EXAMPLE: Record<Exclude<PermissionReason, 'open_pr'>, string[]> = {
  merge_to_base: [
    'git push origin main',
    'gh pr merge 12 --squash',
    'gh api -X PUT repos/me/app/pulls/12/merge',
  ],
  deploy: ['npm publish', 'vercel --prod', 'terraform apply'],
  payment: ['stripe charges create --amount 100'],
  data_deletion: ['gh repo delete me/app --yes'],
  external_send: ['curl -X POST https://example.com/hook -d x'],
};

const ctx = (escalateOn?: EscalationKind[]) => ({
  workspace: os.tmpdir(),
  baseBranch: 'main',
  ...(escalateOn ? { escalateOn } : {}),
});

describe('一覧の操作を、ガードは本当に止める（decide を直接呼ぶ）', () => {
  for (const { reason } of STOPPED_OPERATIONS) {
    it(`${reason}: 既定の設定で、例の操作は、この種類として止めて聞く`, () => {
      for (const command of EXAMPLE[reason as keyof typeof EXAMPLE])
        expect(decide('Bash', { command }, ctx())).toMatchObject({
          behavior: 'deny',
          escalation: reason,
        });
    });

    it(`${reason}: リポジトリが escalation.always から外した種類は、聞かずに通す`, () => {
      const without = ALL_ESCALATIONS.filter((k) => k !== reason);
      // gh での PR のマージは、種類を外しても、分身の本体だけが行う操作として止める（聞かずに断る）
      const asking = EXAMPLE[reason as keyof typeof EXAMPLE].filter(
        (c) => !/gh (?:pr merge|api)/.test(c),
      );
      expect(asking.length).toBeGreaterThan(0);
      for (const command of asking)
        expect(decide('Bash', { command }, ctx(without))).toEqual({
          behavior: 'allow',
        });
    });
  }

  it('merge_to_base を外しても、gh での PR のマージは聞かずに断る（分身の本体だけが行う）', () => {
    const without = ALL_ESCALATIONS.filter((k) => k !== 'merge_to_base');
    const d = decide('Bash', { command: 'gh pr merge 12' }, ctx(without));
    expect(d).toMatchObject({ behavior: 'deny' });
    expect(d).not.toHaveProperty('escalation');
  });

  it('既定のままでも、コマンドの名前で見分けているので、すり抜ける操作がある（一覧が完全ではない根拠）', () => {
    for (const command of [
      'firebase deploy',
      'aws s3 rm --recursive s3://b',
      'rm -rf ./data',
    ])
      expect(decide('Bash', { command }, ctx())).toEqual({ behavior: 'allow' });
  });
});
