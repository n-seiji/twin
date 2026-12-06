import type { GhApi } from '../src/core/tracker';

/** GitHub の Issue 1 件を真似る */
export function fakeGitHub() {
  const issue = {
    number: 1,
    title: 'ログインが面倒',
    body: '毎回パスワードを打つのが面倒',
    html_url: 'https://github.com/me/app/issues/1',
    state: 'open',
    updated_at: '2026-12-01T00:00:00Z',
    // 既定は種類が決まっているチケット（振り分けは各テストで確かめる）
    labels: [{ name: 'twin' }, { name: 'twin:kind/feature' }] as {
      name: string;
    }[],
  };
  const comments: {
    id: number;
    body: string;
    html_url: string;
    created_at: string;
    user: { login: string };
  }[] = [];
  const labelHistory: string[][] = [];
  let clock = 0;
  const now = () =>
    new Date(Date.UTC(2026, 11, 1, 0, 0, ++clock)).toISOString();
  const gh: GhApi = async (method, p, body) => {
    const b = body as Record<string, unknown> | undefined;
    if (method === 'GET' && p === 'repos/me/app/issues/1') return issue;
    if (method === 'GET' && p.startsWith('repos/me/app/issues/1/comments'))
      return p.includes('page=1') ? comments : [];
    if (method === 'GET' && p.startsWith('repos/me/app/labels')) return [];
    if (method === 'POST' && p === 'repos/me/app/labels') return {};
    if (method === 'POST' && p === 'repos/me/app/issues/1/comments') {
      const c = {
        id: comments.length + 1,
        body: String(b?.body),
        html_url: `u#${comments.length + 1}`,
        created_at: now(),
        user: { login: 'me' },
      };
      comments.push(c);
      return c;
    }
    if (method === 'PUT' && p === 'repos/me/app/issues/1/labels') {
      issue.labels = (b?.labels as string[]).map((name) => ({ name }));
      labelHistory.push(b?.labels as string[]);
      return issue.labels;
    }
    if (method === 'GET' && p === 'user') return { login: 'me' };
    throw new Error(`unexpected ${method} ${p}`);
  };
  const reply = (text: string, login = 'me') =>
    comments.push({
      id: comments.length + 1,
      body: text,
      html_url: 'u#reply',
      created_at: now(),
      user: { login },
    });
  return { gh, issue, comments, labelHistory, reply };
}
