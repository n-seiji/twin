import { describe, expect, it } from 'vitest';
import { hasRecord, stationOpen, stationRecords } from '../src/renderer/record';
import { DEFAULT_ROUTES } from '../src/core/domain';
import type {
  RunEvent,
  Stage,
  Ticket,
  TicketComment,
} from '../src/shared/types';

const ticket = (stage: Stage, over: Partial<Ticket> = {}): Ticket => ({
  id: 'me/app#1',
  repo: 'me/app',
  number: 1,
  title: 't',
  body: '',
  author: 'me',
  url: '',
  state: 'open',
  labels: [],
  stage,
  kind: 'feature',
  route: DEFAULT_ROUTES.feature,
  needsHuman: false,
  updatedAt: '2026-12-01T00:00:00Z',
  ...over,
});

let id = 0;
const comment = (
  kind: string,
  attrs: Record<string, string>,
  body: string,
): TicketComment => ({
  id: ++id,
  author: 'me',
  body: `<!-- twin:${kind} -->\n${body}`,
  url: '',
  createdAt: '2026-12-01T00:00:00Z',
  byTwin: true,
  marker: { kind, attrs },
  thumbsUp: 0,
  thumbsDown: 0,
});
const ev = (stage: Stage | undefined, text: string): RunEvent => ({
  ticket: 'me/app#1',
  ...(stage ? { stage } : {}),
  kind: 'agent',
  text,
  at: '2026-12-01T00:00:00Z',
});

describe('stationRecords', () => {
  it('通った段階といまの段階を、古い順に並べる。これからの段階と完了は出さない', () => {
    const r = stationRecords(ticket('implementation'), [], []);
    expect(r.map((x) => x.stage)).toEqual([
      'problem',
      'solutions',
      'selection',
      'spec',
      'implementation',
    ]);
    expect(r.map((x) => x.current)).toEqual([false, false, false, false, true]);
  });

  it('終わったチケットは、手順の全部が通った段階で、いまの段階は無い', () => {
    const r = stationRecords(ticket('done'), [], []);
    expect(r.map((x) => x.stage)).toEqual([
      'problem',
      'solutions',
      'selection',
      'spec',
      'implementation',
      'review',
      'report',
    ]);
    expect(r.some((x) => x.current)).toBe(false);
  });

  it('手順に無い段階にいるときも、いまの段階は記録に出す', () => {
    const r = stationRecords(
      ticket('solutions', { route: DEFAULT_ROUTES.bug }),
      [],
      [],
    );
    expect(r.map((x) => x.stage)).toEqual(['problem', 'solutions']);
    expect(r[1]!.current).toBe(true);
  });

  it('段階が完了の実行の記録（「完了しました」）は、その他に出す', () => {
    const r = stationRecords(ticket('done'), [], [ev('done', '完了しました')]);
    const other = r.find((x) => x.stage === undefined);
    expect(other?.events.map((e) => e.text)).toEqual(['完了しました']);
  });

  it('成果の 1 行は、その段階の最後の記録コメントの、見出しと目印を除いた最初の文', () => {
    const r = stationRecords(
      ticket('review'),
      [
        comment('stage', { stage: 'problem' }, '### 課題\n\n古い成果'),
        comment(
          'stage',
          { stage: 'problem', outcome: 'advance' },
          '### 課題\n\n#### ゴール\nなにか\n\n#### 最小の変更（やらないことを含む）\nこれ\n\n#### 成果\nログインを速くする件だと分かった\n2 行目',
        ),
      ],
      [],
    );
    expect(r[0]!.outcome).toBe('ログインを速くする件だと分かった');
    expect(r[0]!.comments).toHaveLength(2);
  });

  it('記録コメントが無い段階は、成果を空にする（作り話をしない）', () => {
    expect(stationRecords(ticket('selection'), [], [])[0]!.outcome).toBe('');
  });

  it('AI レビューの結果は、実装のレビューの段階（選択のレビューは選択の段階）に付く', () => {
    const r = stationRecords(
      ticket('report'),
      [
        comment(
          'review',
          { gate: 'implementation', verdict: 'approve' },
          '### AI レビュー',
        ),
        comment(
          'review',
          { gate: 'selection', verdict: 'revise' },
          '### AI レビュー',
        ),
      ],
      [],
    );
    const by = (s: Stage) => r.find((x) => x.stage === s)!;
    expect(by('review').outcome).toBe('AI レビュー: 承認');
    expect(by('selection').outcome).toBe('AI レビュー: 要修正');
  });

  it('仕様のコメントの成果の 1 行は、読み戻し用の JSON ではなく、成果の文になる', () => {
    const r = stationRecords(
      ticket('implementation'),
      [
        comment(
          'stage',
          { stage: 'spec', outcome: 'advance' },
          '<!-- twin:spec-detail %7B%22a%22%3A1%7D -->\n### 仕様\n\nキーワード検索を足す仕様にした\n\n#### 受け入れ基準\n| ID | 条件 |',
        ),
      ],
      [],
    );
    expect(r.find((x) => x.stage === 'spec')!.outcome).toBe(
      'キーワード検索を足す仕様にした',
    );
  });

  it('仕様のゲートの AI レビューは、仕様の段階に付く', () => {
    const r = stationRecords(
      ticket('implementation'),
      [
        comment(
          'review',
          { gate: 'spec', verdict: 'approve' },
          '### AI レビュー',
        ),
      ],
      [],
    );
    expect(r.find((x) => x.stage === 'spec')!.outcome).toBe(
      'AI レビュー: 承認',
    );
  });

  it('実行の記録は、段階ごとに分ける。同じ段階に戻ってきた分も、1 つの段階にまとめる', () => {
    const r = stationRecords(
      ticket('review'),
      [],
      [ev('implementation', 'a'), ev('review', 'b'), ev('implementation', 'c')],
    );
    expect(
      r.find((x) => x.stage === 'implementation')!.events.map((e) => e.text),
    ).toEqual(['a', 'c']);
  });

  it('段階の無い記録は、最後の「その他」にまとめる。手順より先の段階の記録も落とさない', () => {
    const r = stationRecords(
      ticket('implementation'),
      [],
      [ev(undefined, 'x'), ev('review', 'y')],
    );
    expect(r.at(-1)!.stage).toBeUndefined();
    expect(r.at(-1)!.events.map((e) => e.text)).toEqual(['x']);
    expect(r.map((x) => x.stage)).toContain('review');
    expect(r.find((x) => x.stage === 'review')!.current).toBe(false);
  });
});

describe('stationOpen（段階の記録を開いて描くか）', () => {
  it('いまの段階は、本人に聞いていないあいだは常に開いている', () => {
    expect(stationOpen(true, false, undefined)).toBe(true);
    expect(stationOpen(true, false, false)).toBe(true);
  });

  it('本人に聞いているあいだ、いまの段階は畳んで始まり、開いた選びは覚える', () => {
    expect(stationOpen(true, true, undefined)).toBe(false);
    expect(stationOpen(true, true, false)).toBe(false);
    expect(stationOpen(true, true, true)).toBe(true);
  });

  it('通った段階は、本人が開いたときだけ開く', () => {
    expect(stationOpen(false, true, undefined)).toBe(false);
    expect(stationOpen(false, false, true)).toBe(true);
  });
});

describe('hasRecord（段階の見出しを押して開けるか）', () => {
  it('コメントも実行の記録も無い、通った段階は開けない', () => {
    const [passed] = stationRecords(ticket('review'), [], []);
    expect(hasRecord(passed!)).toBe(false);
  });

  it('コメントか実行の記録がある、通った段階は開ける', () => {
    const t = ticket('review');
    const [withComment] = stationRecords(
      t,
      [comment('stage', { stage: 'problem' }, '課題を書いた')],
      [],
    );
    const [withEvent] = stationRecords(t, [], [ev('problem', '調べた')]);
    expect(hasRecord(withComment!)).toBe(true);
    expect(hasRecord(withEvent!)).toBe(true);
  });

  it('いまの段階は、記録が無くても案内の文が出るので開ける', () => {
    const current = stationRecords(ticket('review'), [], []).at(-1);
    expect(current?.current).toBe(true);
    expect(hasRecord(current!)).toBe(true);
  });
});
