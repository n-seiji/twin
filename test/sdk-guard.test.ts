import { query } from '@anthropic-ai/claude-agent-sdk';
import { expect, it, vi } from 'vitest';

it.skipIf(process.env.TWIN_LIVE === '1')(
  '通常のテストでは SDK の query を差し替える',
  () => {
    expect(vi.isMockFunction(query)).toBe(true);
  },
);
