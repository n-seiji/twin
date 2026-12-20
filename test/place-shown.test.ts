import { describe, expect, it } from 'vitest';
import { isShownAt, type Where } from '../src/renderer/place-shown';

const KEY = 'me/app#1@10';

const where = (over: Partial<Where> = {}): Where => ({
  covered: () => false,
  reviewOpen: () => false,
  reviewShows: () => false,
  view: () => 'home',
  homeKey: () => KEY,
  paneKey: () => KEY,
  inputVisible: () => true,
  ...over,
});

describe('数えている返答を渡してよい場所', () => {
  it('ホーム: ホームが出ていて、先頭の相談が同じで、入力が見えているとき', () => {
    expect(isShownAt(where(), KEY, 'home')).toBe(true);
    expect(isShownAt(where({ homeKey: () => 'other' }), KEY, 'home')).toBe(
      false,
    );
    expect(isShownAt(where({ inputVisible: () => false }), KEY, 'home')).toBe(
      false,
    );
  });

  it('チケットの面: チケットの画面が出ていて、面の相談が同じで、入力が見えているとき。ホームが出ているあいだは渡さない', () => {
    const tickets = { view: () => 'tickets' as const };
    expect(isShownAt(where(tickets), KEY, 'pane')).toBe(true);
    expect(isShownAt(where(), KEY, 'pane')).toBe(false);
    expect(
      isShownAt(where({ ...tickets, paneKey: () => undefined }), KEY, 'pane'),
    ).toBe(false);
  });

  it('同じ相談が別の場所に出ていても、打った場所以外では渡さない', () => {
    // ホームで打ったが、チケットへ移った（面に同じ相談が出ている）
    expect(isShownAt(where({ view: () => 'tickets' }), KEY, 'home')).toBe(
      false,
    );
    // 面で打ったが、ホームへ移った
    expect(isShownAt(where({ view: () => 'home' }), KEY, 'pane')).toBe(false);
  });

  it('「PR を見る」: 開いていて、その入力が見えているとき。見えていなければ渡さない', () => {
    const open = { reviewOpen: () => true, view: () => 'tickets' as const };
    expect(
      isShownAt(
        where({ ...open, reviewShows: (k) => k === KEY }),
        KEY,
        'review',
      ),
    ).toBe(true);
    expect(isShownAt(where(open), KEY, 'review')).toBe(false);
    expect(isShownAt(where({ reviewShows: () => true }), KEY, 'review')).toBe(
      false,
    );
  });

  it('「PR を見る」を閉じたら、面で同じ相談が見えていても、そこでは渡さない。開いているあいだは、面とホームでも渡さない', () => {
    expect(isShownAt(where({ view: () => 'tickets' }), KEY, 'review')).toBe(
      false,
    );
    const open = { reviewOpen: () => true, view: () => 'tickets' as const };
    expect(isShownAt(where(open), KEY, 'pane')).toBe(false);
    expect(isShownAt(where({ reviewOpen: () => true }), KEY, 'home')).toBe(
      false,
    );
  });

  it('設定の画面などが全面にかぶさっているあいだは、どこでも渡さない', () => {
    const covered = { covered: () => true };
    expect(isShownAt(where(covered), KEY, 'home')).toBe(false);
    expect(
      isShownAt(
        where({ ...covered, reviewOpen: () => true, reviewShows: () => true }),
        KEY,
        'review',
      ),
    ).toBe(false);
  });
});
