import { describe, expect, it } from 'vitest';
import {
  branchName,
  belongsToTicket,
  labelsForStage,
  marker,
  parseMarker,
  parseTicketId,
  stageFromLabels,
} from '../src/core/domain';

describe('ステージとラベル', () => {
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
