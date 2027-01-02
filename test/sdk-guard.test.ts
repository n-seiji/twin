import { query } from '@anthropic-ai/claude-agent-sdk';
import { expect, it, vi } from 'vitest';

it.skipIf(process.env.TWIN_LIVE === '1')(
  '通常のテストでは SDK の query を差し替え、本物を使うテストを動かさない',
  () => {
    expect(vi.isMockFunction(query)).toBe(true);
    expect(process.env.TWIN_LIVE).toBeUndefined();
  },
);
