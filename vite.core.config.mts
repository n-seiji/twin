import { defineConfig } from 'vite';

// 分身の本体（utility プロセス）。
// Agent SDK は同梱の Claude Code の実行ファイルを自分の場所から探すので、バンドルせずに node_modules から読む。
// 配るアプリには forge.config.mts の packageAfterCopy がこれらを node_modules ごと入れる。
export const coreExternals = [
  '@anthropic-ai/claude-agent-sdk',
  'playwright-core',
  'chibi-runtime',
];

export default defineConfig({
  build: {
    rollupOptions: {
      // サブパス（chibi-runtime/tts など）も外に置く
      external: [
        ...coreExternals,
        ...coreExternals.map((name) => new RegExp(`^${name}/`)),
      ],
    },
  },
});
