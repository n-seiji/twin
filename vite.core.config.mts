import { defineConfig } from 'vite';

// 分身の本体（utility プロセス）。
// Agent SDK は同梱の Claude Code の実行ファイルを自分の場所から探すので、バンドルせずに node_modules から読む。
export default defineConfig({
  build: {
    rollupOptions: {
      external: ['@anthropic-ai/claude-agent-sdk', 'playwright-core'],
    },
  },
});
