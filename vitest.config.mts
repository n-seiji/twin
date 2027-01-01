import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: process.env.TWIN_LIVE === '1' ? [] : ['./test/block-sdk.ts'],
  },
});
