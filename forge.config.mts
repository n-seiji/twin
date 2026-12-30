import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerZIP } from '@electron-forge/maker-zip';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import fs from 'node:fs';
import path from 'node:path';
import { coreExternals } from './vite.core.config.mjs';

/**
 * Vite プラグインは .vite（バンドル済みのコード）しかアプリに入れない。
 * core がバンドルせずに読むパッケージ（coreExternals）と、Agent SDK の実行ファイルが入ったプラットフォーム別の
 * パッケージを、ここで node_modules ごと入れる。どれも dependencies を持たない（SDK は zod などを sdk.mjs に
 * 取り込み済み）ので、依存はたどらない。持つようになったら、黙って欠けないようにここで止める。
 */
function copyRuntimeDeps(
  buildPath: string,
  platform: string,
  arch: string,
): void {
  for (const name of [
    ...coreExternals,
    `@anthropic-ai/claude-agent-sdk-${platform}-${arch}`,
  ]) {
    const from = path.join(import.meta.dirname, 'node_modules', name);
    if (!fs.existsSync(from)) {
      throw new Error(
        `packageAfterCopy: ${name} が node_modules にありません（別の CPU 向けのビルドは未対応）`,
      );
    }
    const pkg = JSON.parse(
      fs.readFileSync(path.join(from, 'package.json'), 'utf8'),
    ) as {
      dependencies?: Record<string, string>;
    };
    if (Object.keys(pkg.dependencies ?? {}).length > 0) {
      throw new Error(
        `packageAfterCopy: ${name} に dependencies ができた。copyRuntimeDeps で依存も入れる`,
      );
    }
    fs.cpSync(from, path.join(buildPath, 'node_modules', name), {
      recursive: true,
      dereference: true,
    });
  }
}

const config: ForgeConfig = {
  packagerConfig: {
    // 同梱の Claude Code は実行ファイルなので asar の外に出す（asar の中からは起動できない）
    asar: { unpack: '**/node_modules/@anthropic-ai/claude-agent-sdk-*/claude' },
    // 最初のリリースのあとは変えない（変えると別のアプリとして扱われる）
    appBundleId: 'io.github.n-seiji.twin',
    // 拡張子は付けない（Mac では assets/icon.icns を使う）
    icon: 'assets/icon',
    // 声のモデル（R-31）。asar の外の Contents/Resources/voice-models に置く（chibi-runtime が file:// で読む）
    extraResource: ['assets/voice-models'],
    // 声の入力（R-33）でマイクを使う理由。無いと macOS はマイクの要求を黙って断る
    extendInfo: {
      NSMicrophoneUsageDescription:
        '返事を声で入力するために、マイクを使います。音はこの Mac の中だけで文字にします。',
    },
  },
  rebuildConfig: {},
  hooks: {
    // start と package の前に、声のモデルを置く（置いてあって合うものは取り直さない）
    generateAssets: async () => {
      const { fetchVoiceModels } =
        await import('./scripts/fetch-voice-models.mjs');
      await fetchVoiceModels();
    },
    packageAfterCopy: async (
      _config,
      buildPath,
      _electronVersion,
      platform,
      arch,
    ) => {
      copyRuntimeDeps(buildPath, platform, arch);
    },
  },
  // Mac アプリとして配布する（署名と公証は Forge ではなく release の workflow が scripts/sign-app.sh で行う。docs/releasing.md）
  makers: [new MakerZIP({}, ['darwin'])],
  plugins: [
    new VitePlugin({
      // `build` can specify multiple entry builds, which can be Main process, Preload scripts, Worker process, etc.
      // If you are familiar with Vite configuration, it will look really familiar.
      build: [
        {
          // `entry` is just an alias for `build.lib.entry` in the corresponding file of `config`.
          entry: 'src/main.ts',
          config: 'vite.main.config.mts',
          target: 'main',
        },
        {
          // 分身の本体（コア）。utility プロセスとして起動する
          entry: 'src/core/entry.ts',
          config: 'vite.core.config.mts',
          target: 'main',
        },
        {
          entry: 'src/preload.ts',
          config: 'vite.preload.config.mts',
          target: 'preload',
        },
      ],
      renderer: [
        {
          name: 'main_window',
          config: 'vite.renderer.config.mts',
        },
      ],
    }),
    // Fuses are used to enable/disable various Electron functionality
    // at package time, before code signing the application
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
