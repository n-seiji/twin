import { afterEach, vi } from 'vitest';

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
