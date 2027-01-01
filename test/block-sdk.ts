import { afterEach, vi } from 'vitest';

// test/live は TWIN_LIVE が空でなければ動く。1 以外（0 など）で、本物の認証情報や GitHub に触れさせない。
delete process.env.TWIN_LIVE;

const blocked = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error(
      '通常のテストでは SDK を呼べません。偽の agent を渡してください。',
    );
  }),
);
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: blocked }));
afterEach(() => {
  const calls = blocked.mock.calls.length;
  blocked.mockClear();
  if (calls)
    throw new Error(
      'SDK の呼び出しを遮断しました。偽の agent を渡してください。',
    );
});
