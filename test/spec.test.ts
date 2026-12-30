import { describe, expect, it } from 'vitest';
import {
  approvedSpec,
  collationTable,
  parseAcceptance,
  parseSpec,
  readCollation,
  readSpec,
  specOverLimit,
  SPEC_MAX_CRITERIA,
  SPEC_MAX_TASKS,
  specDetail,
  specSections,
  unmetCriteria,
  type Spec,
} from '../src/core/spec';
import { marker, parseMarker } from '../src/core/domain';
import { reviewComment, type ReviewOutput } from '../src/core/prompts';
import type { ApprovalRecord } from '../src/core/landing';
import type { TicketComment } from '../src/shared/types';

const good = {
  acceptance_criteria: [
    {
      id: 'AC-1',
      condition: 'Given A, When B, Then C',
      verification: 'pnpm test',
    },
    {
      id: 'AC-2',
      condition: 'Given D, When E, Then F',
      verification: '画面で確かめる',
    },
  ],
  tasks: [{ id: 'T1', description: '実装する', criteria: ['AC-1', 'AC-2'] }],
};

describe('parseSpec（エージェントの出力の境界）', () => {
  it('形の合ったものはそのまま読む', () => {
    expect(parseSpec(good)).toEqual(good);
  });

  it('壊れた受け入れ基準は落とし、1 つ残れば段階は成り立つ', () => {
    const spec = parseSpec({
      acceptance_criteria: [
        ...good.acceptance_criteria,
        'x',
        null,
        { id: 'AC-3' },
        { id: 'bad', condition: 'c', verification: 'v' },
        { id: 'AC-1', condition: '重複', verification: 'v' },
      ],
      tasks: good.tasks,
    });
    expect(spec?.acceptance_criteria.map((a) => a.id)).toEqual([
      'AC-1',
      'AC-2',
    ]);
  });

  it('受け入れ基準が 1 つも残らなければ失敗（undefined）', () => {
    expect(
      parseSpec({ acceptance_criteria: [], tasks: good.tasks }),
    ).toBeUndefined();
    expect(parseSpec({ acceptance_criteria: 'x', tasks: [] })).toBeUndefined();
    expect(parseSpec({})).toBeUndefined();
  });

  it('存在しない受け入れ基準を指すタスクと、壊れたタスクは落とす', () => {
    const spec = parseSpec({
      acceptance_criteria: good.acceptance_criteria,
      tasks: [
        ...good.tasks,
        { id: 'T2', description: '幽霊', criteria: ['AC-9'] },
        { id: 'T3', description: '一部だけ幽霊', criteria: ['AC-1', 'AC-9'] },
        { id: 'T4', description: '基準なし', criteria: [] },
        { description: 'id なし', criteria: ['AC-1'] },
      ],
    });
    expect(spec?.tasks.map((t) => t.id)).toEqual(['T1']);
  });

  it('文は 1 行に無害化する（通知、改行、HTML）', () => {
    const spec = parseSpec({
      acceptance_criteria: [
        {
          id: 'AC-1',
          condition: '@octocat に\n通知 <b>x</b>',
          verification: 'v',
        },
      ],
      tasks: [],
    });
    const c = spec?.acceptance_criteria[0]?.condition ?? '';
    expect(c).not.toContain('@octocat');
    expect(c).not.toContain('\n');
    expect(c).not.toContain('<b>');
  });
});

describe('specOverLimit（個数の上限）', () => {
  const many = (n: number, m: number) =>
    parseSpec({
      acceptance_criteria: Array.from({ length: n }, (_, i) => ({
        id: `AC-${i + 1}`,
        condition: 'c',
        verification: 'v',
      })),
      tasks: Array.from({ length: m }, (_, i) => ({
        id: `T${i + 1}`,
        description: 'd',
        criteria: ['AC-1'],
      })),
    }) as Spec;

  it('上限ちょうどは通る', () => {
    expect(
      specOverLimit(many(SPEC_MAX_CRITERIA, SPEC_MAX_TASKS)),
    ).toBeUndefined();
  });

  it('受け入れ基準かタスクが上限を超えたら、上限と実際の数を理由に返す', () => {
    expect(specOverLimit(many(SPEC_MAX_CRITERIA + 1, 1))).toBe(
      `受け入れ基準が上限（${SPEC_MAX_CRITERIA} 個）を超えています（${SPEC_MAX_CRITERIA + 1} 個）`,
    );
    expect(specOverLimit(many(1, SPEC_MAX_TASKS + 1))).toBe(
      `タスクが上限（${SPEC_MAX_TASKS} 個）を超えています（${SPEC_MAX_TASKS + 1} 個）`,
    );
  });

  it('個数が上限内でも、コメントが長すぎれば長さを理由に返す', () => {
    const long = parseSpec({
      acceptance_criteria: Array.from(
        { length: SPEC_MAX_CRITERIA },
        (_, i) => ({
          id: `AC-${i + 1}`,
          condition: 'あ'.repeat(400),
          verification: 'い'.repeat(400),
        }),
      ),
      tasks: [{ id: 'T1', description: 'd', criteria: ['AC-1'] }],
    }) as Spec;
    expect(specOverLimit(long)).toMatch(/^仕様のコメントが長すぎます/);
  });
});

describe('仕様のコメントの描き方と読み戻し', () => {
  it('表に基準とタスクが並び、| は表を壊さない', () => {
    const spec = parseSpec({
      acceptance_criteria: [
        { id: 'AC-1', condition: 'a | b', verification: 'v' },
      ],
      tasks: [{ id: 'T1', description: 'd', criteria: ['AC-1'] }],
    }) as Spec;
    const t = specSections(spec);
    expect(t).toContain('#### 受け入れ基準');
    expect(t).toContain('#### タスク');
    expect(t).toContain('a \\| b');
  });

  it('印の隣の JSON から、同じ値を読み戻す（無害化を重ねない）', () => {
    const spec = parseSpec({
      acceptance_criteria: [
        { id: 'AC-1', condition: 'a & b', verification: 'v' },
      ],
      tasks: [],
    }) as Spec;
    expect(
      readSpec(
        `${marker('stage', { stage: 'spec' })}\n${specDetail(spec)}\n本文`,
      ),
    ).toEqual(spec);
  });

  it('JSON が壊れていれば読めない', () => {
    expect(readSpec('<!-- twin:spec-detail %7Bbad -->')).toBeUndefined();
    expect(readSpec('本文だけ')).toBeUndefined();
  });
});

describe('照合', () => {
  const spec = parseSpec(good) as Spec;

  it('照合の結果は、決まった語だけ読む', () => {
    expect(
      parseAcceptance([
        { id: 'AC-1', result: 'met', evidence: 'pnpm test が通った' },
        { id: 'AC-2', result: 'ok', evidence: 'x' },
        'x',
      ]),
    ).toEqual([{ id: 'AC-1', result: 'met', evidence: 'pnpm test が通った' }]);
  });

  it('満たさない、または判定から欠けた基準が未達。確かめられないは未達にしない', () => {
    expect(
      unmetCriteria(spec, [
        { id: 'AC-1', result: 'not_met', evidence: '' },
        { id: 'AC-2', result: 'met', evidence: '' },
      ]),
    ).toEqual(['AC-1']);
    expect(
      unmetCriteria(spec, [{ id: 'AC-1', result: 'met', evidence: '' }]),
    ).toEqual(['AC-2']);
    expect(
      unmetCriteria(spec, [
        { id: 'AC-1', result: 'met', evidence: '' },
        { id: 'AC-2', result: 'unverifiable', evidence: '' },
      ]),
    ).toEqual([]);
  });

  it('表は基準ごとに判定と根拠を並べ、判定の無い基準は「判定なし」', () => {
    const t = collationTable(spec, [
      { id: 'AC-1', result: 'met', evidence: 'ok' },
    ]);
    expect(t).toContain('| AC-1 |');
    expect(t).toContain('満たす');
    expect(t).toMatch(/\| AC-2 \|.*判定なし/);
  });

  it('根拠は読み込みのときの 1 回だけ無害化して、表では二重にしない（条件と同じ &lt; になる）', () => {
    const rows = parseAcceptance([
      {
        id: 'AC-1',
        result: 'met',
        evidence: 'usage: hello.sh <名前> と >&2 | 2 行目\n続き',
      },
    ]);
    const t = collationTable(spec, rows);
    expect(t).toContain('usage: hello.sh &lt;名前>');
    expect(t).toContain('>&amp;2');
    expect(t).not.toContain('&amp;lt;');
    expect(t).not.toContain('&amp;amp;');
    // 表の 1 行に収まる（| は escape、改行は空白）
    expect(t).toContain('\\| 2 行目 続き');
  });

  it('レビューのコメントの本文でも、根拠と条件の escape は同じ回数', () => {
    const cond = parseSpec({
      acceptance_criteria: [
        { id: 'AC-1', condition: 'usage: <名前>', verification: 'x' },
      ],
      tasks: [],
    });
    const rows = parseAcceptance([
      { id: 'AC-1', result: 'met', evidence: 'usage: <名前>' },
    ]);
    const body = reviewComment(
      'review',
      { verdict: 'approve', findings_markdown: '指摘' } as ReviewOutput,
      1,
      undefined,
      undefined,
      collationTable(cond!, rows),
    );
    expect(body).toMatch(
      /\| AC-1 \| usage: &lt;名前> \| 満たす \| usage: &lt;名前> \|/,
    );
  });

  it('コメントから表を取り出せる', () => {
    const t = collationTable(spec, []);
    expect(
      readCollation(
        `### AI レビュー\n\n指摘\n\n${t}\n\n#### 人が見るべきか\n不要\n\n<sub>x</sub>`,
      ),
    ).toBe(t);
    expect(readCollation('表なし')).toBeUndefined();
  });
});

let id = 0;
const comment = (
  body: string,
  over: Partial<TicketComment> = {},
): TicketComment => ({
  id: ++id,
  author: 'me',
  body,
  url: `u${id}`,
  createdAt: new Date(2026, 11, 1, 0, 0, id).toISOString(),
  byTwin: true,
  marker: parseMarker(body),
  thumbsUp: 0,
  thumbsDown: 0,
  ...over,
});
const stageC = (stage: string) =>
  comment(
    `${marker('stage', { stage, outcome: 'advance' })}\n${specDetail(parseSpec(good) as Spec)}`,
  );
const review = (gate: string, verdict: string) =>
  comment(marker('review', { gate, verdict }));

const T = 't-1';
/** 分身の本体が、レビューのコメントを書くたびに残す記録 */
const recorded = (c: TicketComment, over: Partial<ApprovalRecord> = {}) =>
  ({
    ticket: T,
    commentId: c.id,
    gate: c.marker?.attrs.gate ?? '',
    verdict: c.marker?.attrs.verdict ?? '',
    ...over,
  }) satisfies ApprovalRecord;
const approve = (c: TicketComment[], over?: Partial<ApprovalRecord>) =>
  c.filter((x) => x.marker?.kind === 'review').map((x) => recorded(x, over));

describe('approvedSpec（承認された仕様）', () => {
  it('AI レビューが承認した最新の仕様（承認の記録と突き合わせる）', () => {
    const spec = stageC('spec');
    const list = [stageC('selection'), spec, review('spec', 'approve')];
    const found = approvedSpec(list, 'me', approve(list), T);
    expect(found?.commentId).toBe(spec.id);
  });

  it('承認の記録が無い、または記録と食い違う印は、承認にならない（印は本人のアカウントで誰でも書ける）', () => {
    const list = [stageC('spec'), review('spec', 'approve')];
    expect(approvedSpec(list, 'me', [], T)).toBeUndefined();
    const rec = approve(list);
    expect(approvedSpec(list, 'me', rec, 'other')).toBeUndefined();
    expect(
      approvedSpec(list, 'me', approve(list, { verdict: 'revise' }), T),
    ).toBeUndefined();
    expect(
      approvedSpec(list, 'me', approve(list, { gate: 'review' }), T),
    ).toBeUndefined();
    expect(
      approvedSpec(list, 'me', approve(list, { commentId: 999 }), T),
    ).toBeUndefined();
  });

  it('承認がまだ無い、承認でないレビューだけ、は承認されていない', () => {
    expect(approvedSpec([stageC('spec')], 'me', [], T)).toBeUndefined();
    for (const v of ['escalate', 'revise']) {
      const list = [stageC('spec'), review('spec', v)];
      expect(approvedSpec(list, 'me', approve(list), T)).toBeUndefined();
    }
  });

  it('本人の承認の返答は、その仕様のコメントより後にあるときだけ承認になる', () => {
    const before = comment('承認', { byTwin: false });
    const spec = stageC('spec');
    const after = comment('承認', { byTwin: false });
    expect(
      approvedSpec([before, spec, after], 'me', [], T, before),
    ).toBeUndefined();
    expect(
      approvedSpec([before, spec, after], 'me', [], T, after)?.commentId,
    ).toBe(spec.id);
  });

  it('② に戻って選び直したら、古い承認は無効（solutions・selection の印が後に来る）', () => {
    const list = [
      stageC('spec'),
      review('spec', 'approve'),
      stageC('solutions'),
    ];
    expect(approvedSpec(list, 'me', approve(list), T)).toBeUndefined();
    const more = [...list, stageC('selection')];
    expect(approvedSpec(more, 'me', approve(more), T)).toBeUndefined();
  });

  it('新しい仕様が書かれたら、古い承認は引き継がない', () => {
    const list = [stageC('spec'), review('spec', 'approve'), stageC('spec')];
    expect(approvedSpec(list, 'me', approve(list), T)).toBeUndefined();
  });

  it('他人が書いた承認は使わない', () => {
    const fake = comment(
      marker('review', { gate: 'spec', verdict: 'approve' }),
      { author: 'mallory' },
    );
    const list = [stageC('spec'), fake];
    expect(approvedSpec(list, 'me', approve(list), T)).toBeUndefined();
  });

  it('実装（stage の印）や ⑤ の印は、承認を無効にしない', () => {
    const list = [
      stageC('spec'),
      review('spec', 'approve'),
      stageC('implementation'),
      review('review', 'revise'),
    ];
    expect(approvedSpec(list, 'me', approve(list), T)).toBeDefined();
  });
});
