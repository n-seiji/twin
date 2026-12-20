import { describe, expect, it } from 'vitest';
import { DEFAULT_DEFINITIONS, type KindDef } from '../src/shared/definitions';
import {
  addKind,
  becomingCodeChanging,
  explainSaveError,
  idProblem,
  moveKind,
  openTicketCount,
  removeKind,
  restoreKind,
  sameKinds,
  setKindId,
  toggleStage,
  updateKind,
} from '../src/renderer/kind-edit';
import type { Ticket } from '../src/shared/types';

const kinds = DEFAULT_DEFINITIONS.kinds;
const ids = (list: readonly KindDef[]) => list.map((k) => k.id);

describe('種類の編集（元の一覧は書き換えず、新しい一覧を返す）', () => {
  it('種類を足すと末尾に付き、id は既存と重ならない', () => {
    const next = addKind(kinds);
    expect(ids(next)).toEqual([...ids(kinds), 'new-kind']);
    expect(ids(addKind(next))).toContain('new-kind-2');
    expect(kinds).toHaveLength(4);
  });

  it('足した種類は、コードを変える既定の手順を持つ（実装があればレビューもある）', () => {
    const added = addKind(kinds).at(-1)!;
    expect(added.changes).toBe('code');
    expect(added.route).toContain('implementation');
    expect(added.route).toContain('review');
    expect(added.route.at(-1)).toBe('done');
  });

  it('値を変えるのは、その id の種類だけ。色は undefined で外せる', () => {
    const next = updateKind(kinds, 'bug', { name: '不具合', color: undefined });
    expect(next.find((k) => k.id === 'bug')).toMatchObject({ name: '不具合' });
    expect(next.find((k) => k.id === 'bug')?.color).toBeUndefined();
    expect(next.find((k) => k.id === 'docs')).toEqual(kinds[2]);
  });

  it('報告だけにすると、手順から実装が外れる（実装は変更を作る）', () => {
    const next = updateKind(kinds, 'bug', { changes: 'none' }).find(
      (k) => k.id === 'bug',
    )!;
    expect(next.route).not.toContain('implementation');
    expect(next.route.at(-1)).toBe('done');
  });

  it('手順の段階を切り替える: 実装を足すとレビューも付き、レビューを外すと実装も外れる', () => {
    expect(
      toggleStage(['problem', 'report', 'done'], 'implementation'),
    ).toEqual(['problem', 'implementation', 'review', 'report', 'done']);
    expect(
      toggleStage(
        ['problem', 'implementation', 'review', 'report', 'done'],
        'review',
      ),
    ).toEqual(['problem', 'report', 'done']);
    expect(toggleStage(['problem', 'report', 'done'], 'selection')).toEqual([
      'problem',
      'selection',
      'report',
      'done',
    ]);
  });

  it('完了は外せない', () => {
    expect(toggleStage(['problem', 'done'], 'done')).toEqual([
      'problem',
      'done',
    ]);
  });

  it('並べ替えは 1 つ隣と入れ替える。端では動かない', () => {
    expect(ids(moveKind(kinds, 'bug', -1))).toEqual([
      'bug',
      'feature',
      'docs',
      'investigation',
    ]);
    expect(moveKind(kinds, 'feature', -1)).toEqual(kinds);
    expect(moveKind(kinds, 'investigation', 1)).toEqual(kinds);
  });

  it('報告だけの種類を先頭には動かさない（先頭は、種類の決まっていないチケットの受け皿）', () => {
    const onlyTwo = [kinds[0]!, kinds[3]!];
    expect(moveKind(onlyTwo, 'investigation', -1)).toEqual(onlyTwo);
    expect(moveKind(onlyTwo, 'feature', 1)).toEqual(onlyTwo);
  });

  it('消した種類は、元の位置に戻せる', () => {
    const { rest, removed } = removeKind(kinds, 'docs');
    expect(ids(rest)).toEqual(['feature', 'bug', 'investigation']);
    expect(ids(restoreKind(rest, removed))).toEqual(ids(kinds));
  });
});

describe('変更の有無', () => {
  it('同じ内容なら、キーの順や色の持ち方が違っても同じ', () => {
    const a = updateKind(kinds, 'bug', { color: 'red' });
    const reordered = a.map((k) => ({ ...k }));
    expect(sameKinds(a, reordered)).toBe(true);
    expect(
      sameKinds(kinds, updateKind(kinds, 'bug', { color: undefined })),
    ).toBe(false);
    expect(sameKinds(kinds, kinds.slice(0, 3))).toBe(false);
  });

  it('保存前の種類の id は、付け替えられる', () => {
    expect(
      ids(setKindId(addKind(kinds), 'new-kind', 'refactor', [])).at(-1),
    ).toBe('refactor');
  });

  it('保存してある種類と、消す予定の種類の id は、新しい種類に使えない', () => {
    const reserved = ['investigation'];
    const draft = removeKind(kinds, 'investigation').rest;
    // 足すときの id も避ける
    expect(ids(addKind(draft, ['new-kind', 'new-kind-2'])).at(-1)).toBe(
      'new-kind-3',
    );
    const added = addKind(draft, reserved);
    expect(
      ids(setKindId(added, 'new-kind', 'investigation', reserved)),
    ).toEqual(ids(added));
    // 消していない保存済みの種類の id も同じ
    expect(
      ids(setKindId(added, 'new-kind', 'bug', ['bug', 'investigation'])),
    ).toEqual(ids(added));
    expect(idProblem(added, 'new-kind', 'investigation', reserved)).toMatch(
      /使えません/,
    );
    expect(idProblem(added, 'new-kind', 'docs', [])).toMatch(/使えません/);
    expect(idProblem(added, 'new-kind', 'fresh', reserved)).toBeUndefined();
    // 自分の今の id に戻すのは問題ない
    expect(idProblem(added, 'new-kind', 'new-kind', reserved)).toBeUndefined();
  });
});

describe('報告だけからコードを変えるものへ', () => {
  it('保存してある報告だけの種類を code にした id だけ返す', () => {
    const draft = updateKind(
      updateKind(kinds, 'investigation', { changes: 'code' }),
      'bug',
      { name: '不具合' },
    );
    expect(becomingCodeChanging(kinds, draft)).toEqual(['investigation']);
    expect(becomingCodeChanging(kinds, kinds)).toEqual([]);
    // 消して足し直しても（id が同じなら）同じ扱い
    expect(
      becomingCodeChanging(
        kinds,
        addKind(removeKind(kinds, 'investigation').rest).map((k) =>
          k.id === 'new-kind' ? { ...k, id: 'investigation' } : k,
        ),
      ),
    ).toEqual(['investigation']);
  });
});

const ticket = (n: number, kind: string | undefined, state = 'open'): Ticket =>
  ({ id: `a/b#${n}`, number: n, kind, state }) as Ticket;

describe('消す種類を持つ、開いているチケットの数', () => {
  it('開いていて、その種類のものだけ数える', () => {
    const tickets = [
      ticket(1, 'bug'),
      ticket(2, 'bug', 'closed'),
      ticket(3, 'docs'),
      ticket(4, undefined),
      ticket(5, 'bug'),
    ];
    expect(openTicketCount(tickets, 'bug')).toBe(2);
    expect(openTicketCount(tickets, 'investigation')).toBe(0);
  });
});

describe('保存の誤りを、本人の言葉で', () => {
  const draft = [
    { ...kinds[0]!, name: '機能' },
    { ...kinds[1]!, name: 'バグ' },
  ];

  it('核の「kinds[i].項目」を、種類の名前と項目の呼び名にして、1 件ずつに分ける', () => {
    const message =
      "Error invoking remote method 'twin:saveDefinitions': Error: 定義に誤りがあります:\n- kinds[1].definition は、空でない文字で書きます\n- kinds[1].route: 手順は done で終わります";
    expect(explainSaveError(message, draft)).toEqual([
      '「バグ」の 定義 は、空でない文字で書きます',
      '「バグ」の 手順: 手順は done で終わります',
    ]);
  });

  it('1 件だけの誤りも、同じ形で返る', () => {
    expect(
      explainSaveError(
        'kinds[0]（先頭）は changes: none にできません。',
        draft,
      ),
    ).toEqual(['「機能」（先頭）は changes: none にできません。']);
  });
});
