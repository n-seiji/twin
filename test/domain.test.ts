import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ROUTES,
  STAGES,
  branchName,
  belongsToTicket,
  kindFromLabels,
  labelDefs,
  labelsForKind,
  labelsForStage,
  marker,
  nextStage,
  parseMarker,
  parseTicketId,
  routeFor,
  skippedStages,
  stageFromLabels,
  validateRoute,
  widenKind,
} from '../src/core/domain';

describe('ステージとラベル', () => {
  it('仕様の段階は選択と実装のあいだにあり、ラベルがある', () => {
    expect(STAGES.indexOf('spec')).toBe(STAGES.indexOf('selection') + 1);
    expect(STAGES.indexOf('implementation')).toBe(STAGES.indexOf('spec') + 1);
    expect(labelDefs([]).map((l) => l.name)).toContain('twin:spec');
  });

  it('ラベルからステージを求める。無ければ problem', () => {
    expect(stageFromLabels(['twin', 'twin:selection'])).toBe('selection');
    expect(stageFromLabels(['twin'])).toBe('problem');
  });

  it('ステージのラベルは 1 つだけにし、他のラベルは残す', () => {
    expect(
      labelsForStage(
        ['bug', 'twin', 'twin:problem', 'twin:needs-human'],
        'solutions',
      ),
    ).toEqual(['bug', 'twin', 'twin:needs-human', 'twin:solutions']);
    expect(labelsForStage(['bug'], 'problem')).toEqual([
      'twin',
      'bug',
      'twin:problem',
    ]);
  });
});

describe('チケットの ID', () => {
  it('owner/repo#123 と Issue の URL を読む', () => {
    expect(parseTicketId('n-seiji/twin#12')).toEqual({
      repo: 'n-seiji/twin',
      number: 12,
    });
    expect(
      parseTicketId('https://github.com/n-seiji/twin/issues/7#issuecomment-1'),
    ).toEqual({ repo: 'n-seiji/twin', number: 7 });
    expect(parseTicketId('twin#12')).toBeUndefined();
  });

  it('作業ブランチは twin/<repo>-<number>', () => {
    expect(branchName({ repo: 'n-seiji/team', number: 3 })).toBe('twin/team-3');
  });
});

describe('コメントの印', () => {
  it('書いた印を読み戻せる', () => {
    const m = marker('decision', {
      id: 'd-1',
      stage: 'selection',
      confidence: 'medium',
      empty: undefined,
    });
    expect(m).toBe(
      '<!-- twin:decision id=d-1 stage=selection confidence=medium -->',
    );
    expect(parseMarker(`${m}\n### 判断`)).toEqual({
      kind: 'decision',
      attrs: { id: 'd-1', stage: 'selection', confidence: 'medium' },
    });
    expect(parseMarker('ふつうのコメント')).toBeUndefined();
  });
});

describe('belongsToTicket（PR がそのチケットのものか）', () => {
  const ref = { repo: 'me/app', number: 1 };
  const pr = (repo: string, title = 't', body = '') => ({ repo, title, body });

  it('チケットと同じ repo の PR は、ブランチ名で引いたものなので常に対象', () => {
    expect(belongsToTicket(pr('me/app'), ref)).toBe(true);
  });

  it('別の repo の PR は、owner/repo#N で参照しているときだけ対象。同名の別 repo の Issue 1 番は対象にしない', () => {
    expect(belongsToTicket(pr('acme/app'), ref)).toBe(false);
    expect(belongsToTicket(pr('acme/app', 't', 'Closes #1'), ref)).toBe(false);
    expect(belongsToTicket(pr('acme/app', 't', 'Closes me/app#1'), ref)).toBe(
      true,
    );
    expect(belongsToTicket(pr('acme/app', 'fix me/app#1'), ref)).toBe(true);
    expect(belongsToTicket(pr('acme/app', 't', 'me/app#12'), ref)).toBe(false);
  });
});

describe('parseMarker の位置', () => {
  it('1 行目の印だけを読む', () => {
    expect(parseMarker('<!-- twin:stage stage=problem -->\n本文')?.kind).toBe(
      'stage',
    );
    expect(parseMarker('引用\n<!-- twin:stage -->')).toBeUndefined();
    expect(parseMarker('> <!-- twin:stage -->')).toBeUndefined();
  });
});

describe('種類と手順（route）', () => {
  it('種類のラベルから種類を読む。無ければ未判定で、手順は機能と同じ', () => {
    expect(kindFromLabels(['twin', 'twin:kind/docs'])).toBe('docs');
    expect(kindFromLabels(['twin', 'twin:kind/unknown'])).toBeUndefined();
    expect(kindFromLabels(['twin'])).toBeUndefined();
    expect(routeFor(undefined)).toEqual(DEFAULT_ROUTES.feature);
    expect(routeFor('investigation')).toEqual(['problem', 'report', 'done']);
  });

  it('種類のラベルは 1 つだけにし、ステージのラベルは残す', () => {
    expect(
      labelsForKind(['twin', 'twin:kind/docs', 'twin:review'], 'bug'),
    ).toEqual(['twin', 'twin:review', 'twin:kind/bug']);
    expect(labelsForStage(['twin', 'twin:kind/docs'], 'review')).toEqual([
      'twin',
      'twin:kind/docs',
      'twin:review',
    ]);
  });

  it('既定の手順はどれも done で終わり、実装を含むならレビューも含む', () => {
    for (const route of Object.values(DEFAULT_ROUTES)) {
      expect(route.at(-1)).toBe('done');
      expect(() => validateRoute(route)).not.toThrow();
    }
  });

  it('実装があってレビューが無い手順、done で終わらない手順、未知や順序違いのステージは拒む', () => {
    expect(() => validateRoute(['implementation', 'report', 'done'])).toThrow(
      'review',
    );
    expect(() => validateRoute(['implementation', 'review', 'report'])).toThrow(
      'done',
    );
    expect(() => validateRoute(['nope' as never, 'done'])).toThrow('nope');
    expect(() => validateRoute(['review', 'implementation', 'done'])).toThrow(
      '順',
    );
  });

  it('次のステージは手順の中で決まる。手順に無いステージからは、順序で後ろの最初のステージへ', () => {
    const docs = DEFAULT_ROUTES.docs;
    expect(nextStage('implementation', docs)).toBe('review');
    expect(nextStage('report', docs)).toBe('done');
    expect(nextStage('done', docs)).toBe('done');
    expect(nextStage('problem', docs)).toBe('implementation');
    expect(nextStage('selection', DEFAULT_ROUTES.bug)).toBe('implementation');
    expect(nextStage('problem', DEFAULT_ROUTES.feature)).toBe('solutions');
  });

  it('手順に無いステージへ戻るときは、それを含む最小の手順まで種類を広げる', () => {
    expect(widenKind('docs', 'implementation')).toBeUndefined();
    expect(widenKind('docs', 'problem')).toBe('bug');
    expect(widenKind('docs', 'solutions')).toBe('feature');
    expect(widenKind('bug', 'solutions')).toBe('feature');
    expect(widenKind('bug', 'implementation')).toBeUndefined();
    expect(widenKind(undefined, 'solutions')).toBeUndefined();
    expect(widenKind('feature', 'solutions')).toBeUndefined();
    expect(widenKind('investigation', 'solutions')).toBe('feature');
    expect(widenKind('investigation', 'problem')).toBeUndefined();
  });

  it('省くステージを数える（done は数えない）', () => {
    expect(skippedStages(DEFAULT_ROUTES.bug)).toEqual([
      'solutions',
      'selection',
      'spec',
    ]);
    expect(skippedStages(DEFAULT_ROUTES.feature)).toEqual([]);
  });
});
