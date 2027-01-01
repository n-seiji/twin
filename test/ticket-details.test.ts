import { describe, expect, it } from 'vitest';
import {
  createTicketDetails,
  sameDetail,
  withLatestPriority,
  paneScroll,
} from '../src/renderer/ticket-details';
import { ticket } from './chat-fixtures';
import type { TicketDetail } from '../src/shared/types';

const t = ticket({ needsHuman: true, updatedAt: '2026-12-30T12:00:00Z' });
const detail: TicketDetail = {
  ticket: t,
  comments: [],
  pullRequests: [],
  pullRequestErrors: [],
};

describe('チケットを選んだときに先に見せる詳細', () => {
  it('一覧と同じ版だけ出し、答えを渡した相談は出し直さない', () => {
    const cache = createTicketDetails();
    cache.begin(t.id)(detail);
    expect(cache.get(t)).toEqual(detail);
    expect(
      cache.get({ ...t, updatedAt: '2026-12-30T12:00:01Z' }),
    ).toBeUndefined();
    expect(cache.get({ ...t, answeredConsultation: 123 })).toBeUndefined();
  });

  it('GitHub の更新日時が変わらなくても一覧で付け直した優先度を使う', () => {
    const cache = createTicketDetails();
    cache.begin(t.id)(detail);
    const priority = {
      urgent: true,
      important: false,
      reason: '',
      by: 'owner' as const,
      at: '2026-12-31T00:00:00Z',
    };
    expect(cache.get({ ...t, priority })?.ticket.priority).toEqual(priority);
    expect(detail.ticket.priority).toBeUndefined();
  });

  it('読み直しの途中で押した優先度を表示し、逆に詳細が新しければ詳細を採る', () => {
    const old = {
      urgent: false,
      important: false,
      reason: '',
      by: 'owner' as const,
      at: '2026-12-31T00:00:00Z',
    };
    const fresh = { ...old, urgent: true, at: '2026-12-31T00:00:01Z' };
    const updated = { ...t, body: '変わった本文', priority: old };
    expect(withLatestPriority(updated, fresh)).toEqual({
      ...updated,
      priority: fresh,
    });
    const cache = createTicketDetails();
    cache.begin(t.id)({ ...detail, ticket: { ...t, priority: fresh } });
    expect(cache.get({ ...t, priority: old })?.ticket.priority).toEqual(fresh);
  });

  it('記録の更新では末尾を追い、読み返し中や相談の表示中は位置を保つ', () => {
    const state = {
      reopened: false,
      hadConsult: false,
      consult: false,
      atBottom: true,
    };
    expect(paneScroll(state)).toBe('bottom');
    expect(paneScroll({ ...state, atBottom: false })).toBe('keep');
    expect(paneScroll({ ...state, consult: true, hadConsult: true })).toBe(
      'keep',
    );
    expect(paneScroll({ ...state, consult: true })).toBe('top');
    expect(paneScroll({ ...state, atBottom: false, reopened: true })).toBe(
      'bottom',
    );
  });

  it('相談の先読みが後から終わっても、面で読み直した結果を保つ', () => {
    const cache = createTicketDetails();
    const earlier = cache.begin(t.id);
    const fresh = { ...detail, pullRequestErrors: ['取得失敗'] };
    cache.begin(t.id)(fresh);
    earlier(detail);
    expect(cache.get(t)).toEqual(fresh);
  });

  it('一覧から消えたときは読みかけの結果も捨てる', () => {
    const cache = createTicketDetails();
    cache.begin(t.id)(detail);
    const save = cache.begin(t.id);
    cache.retain([ticket({ id: 'other/repo#1' })]);
    save(detail);
    expect(cache.get(t)).toBeUndefined();
  });

  it('Issue の更新日時が同じでも PR の読み取り結果が変われば面を更新する', () => {
    expect(sameDetail(detail, structuredClone(detail))).toBe(true);
    expect(
      sameDetail(detail, { ...detail, pullRequestErrors: ['取得失敗'] }),
    ).toBe(false);
  });
});
