import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { CheckResult } from '../../shared/types';
import { augmentedPath } from '../env';

const execFileAsync = promisify(execFile);
const TITLE = 'mise で入れたツールを見つけられるか';

/** 分身が使う外部コマンド。required が false のものは無くても動く */
const TOOLS: { name: string; required: boolean; versionArgs: string[] }[] = [
  { name: 'git', required: true, versionArgs: ['--version'] },
  { name: 'gh', required: true, versionArgs: ['--version'] },
  { name: 'ghq', required: true, versionArgs: ['--version'] },
  { name: 'hop', required: true, versionArgs: ['--version'] },
  { name: 'mise', required: false, versionArgs: ['--version'] },
  { name: 'entire', required: false, versionArgs: ['version'] },
];

export function which(name: string, searchPath: string): string | undefined {
  for (const dir of searchPath.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // 次の場所を探す
    }
  }
  return undefined;
}

/**
 * 確かめること 4: Finder から起動したアプリが、mise などで入れたツールを見つけられるか。
 * 起動したときの PATH と、よく使われる場所を足した PATH の両方で探す。
 */
export async function checkTools(): Promise<CheckResult> {
  const rawPath = process.env.PATH ?? '';
  const searchPath = augmentedPath(rawPath);
  const found: Record<string, unknown> = {};
  const missingRequired: string[] = [];
  const onlyViaAugmented: string[] = [];

  for (const tool of TOOLS) {
    const location = which(tool.name, searchPath);
    if (!location) {
      found[tool.name] = null;
      if (tool.required) missingRequired.push(tool.name);
      continue;
    }
    if (!which(tool.name, rawPath)) onlyViaAugmented.push(tool.name);
    let version = '';
    try {
      const { stdout, stderr } = await execFileAsync(
        location,
        tool.versionArgs,
        {
          timeout: 10_000,
          env: { ...process.env, PATH: searchPath },
        },
      );
      version = (stdout || stderr).trim().split('\n')[0] ?? '';
    } catch {
      version = '（バージョン取得に失敗）';
    }
    found[tool.name] = { path: location, version };
  }

  const status =
    missingRequired.length > 0
      ? 'fail'
      : onlyViaAugmented.length > 0
        ? 'warn'
        : 'ok';
  const summary =
    missingRequired.length > 0
      ? `見つからない: ${missingRequired.join(', ')}（mise install で入れてください）`
      : onlyViaAugmented.length > 0
        ? `見つかったが、起動時の PATH には無い: ${onlyViaAugmented.join(', ')}（補った PATH で動きます）`
        : '必要なツールはすべて見つかりました';
  return {
    id: 'tools',
    title: TITLE,
    status,
    summary,
    details: { found, launchPath: rawPath },
  };
}
