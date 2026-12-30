import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type { TwinConfig } from '../shared/types';
import { DEFINITIONS_FILE, defaultDefinitionsText } from './definitions';

/**
 * TWIN_HOME（仕様書 5.1）。分身自身のデータの置き場所。
 * Mac アプリでは ~/Library/Application Support/twin を使う（main が渡す）。
 *
 *   config.yaml     全体設定
 *   profile.md      判断基準（コードのリポジトリには入れない）
 *   definitions.yaml  チケットの種類の定義（分身が振り分けに読む）
 *   feedback.jsonl  回収したフィードバック
 *   chat.jsonl      「分身に聞く」の会話
 *   runs.jsonl      実行の記録（費用など）
 *   logs/           構造化ログ
 *   state/          実行中の状態（消えてよい）
 */

export const DEFAULT_CONFIG: TwinConfig = {
  repos: [],
  autonomy: 'supervised',
  defaults: { base_branch: 'main', branch_prefix: 'twin/' },
  claude: {
    model: undefined,
    monthly_budget_usd: 100,
    run_budget_usd: 10,
    max_turns: 60,
  },
  preview: { port_range: [4900, 4999] },
};

const PROFILE_TEMPLATE = `# 判断基準（profile）

分身が判断するときに毎回読む。各項目には根拠（本人の発言やフィードバックの URL）を付ける。
根拠のない推測は書かない。フィードバックを回収すると、分身がここを更新する。

## 優先順位

（未記入）

## 原則

（未記入）
`;

export class TwinHome {
  constructor(readonly dir: string) {}

  file(...parts: string[]): string {
    return path.join(this.dir, ...parts);
  }

  ensure(): void {
    for (const sub of ['', 'logs', 'state'])
      fs.mkdirSync(this.file(sub), { recursive: true });
    if (!fs.existsSync(this.file('config.yaml')))
      this.saveConfig(DEFAULT_CONFIG);
    if (!fs.existsSync(this.file('profile.md')))
      fs.writeFileSync(this.file('profile.md'), PROFILE_TEMPLATE);
    if (!fs.existsSync(this.file(DEFINITIONS_FILE)))
      fs.writeFileSync(this.file(DEFINITIONS_FILE), defaultDefinitionsText());
  }

  loadConfig(): TwinConfig {
    try {
      return normalizeConfig(
        YAML.parse(fs.readFileSync(this.file('config.yaml'), 'utf8')),
      );
    } catch {
      return structuredClone(DEFAULT_CONFIG);
    }
  }

  saveConfig(config: TwinConfig): void {
    const header =
      '# twin の設定（仕様書 5.2）。秘密の値（API キーなど）は書かない\n';
    fs.writeFileSync(
      this.file('config.yaml'),
      header + YAML.stringify(normalizeConfig(config)),
    );
  }

  profile(): string {
    try {
      return fs.readFileSync(this.file('profile.md'), 'utf8');
    } catch {
      return '';
    }
  }

  saveProfile(text: string): void {
    fs.writeFileSync(this.file('profile.md'), text);
  }

  appendJsonl(name: string, record: unknown): void {
    // ログには道具の引数や発言が入るので、本人だけが読めるようにして作る
    fs.appendFileSync(this.file(name), JSON.stringify(record) + '\n', {
      mode: 0o600,
    });
  }

  /** 行を読んで、変えたものを一時ファイルに書いてから置き換える（書き換えの途中で壊れないように） */
  rewriteJsonl<T>(name: string, change: (rows: T[]) => T[]): void {
    const file = this.file(name);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(
      tmp,
      change(this.readJsonl<T>(name))
        .map((r) => JSON.stringify(r) + '\n')
        .join(''),
      { mode: 0o600 },
    );
    fs.renameSync(tmp, file);
  }

  readJsonl<T>(name: string): T[] {
    try {
      return fs
        .readFileSync(this.file(name), 'utf8')
        .split('\n')
        .filter(Boolean)
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as T];
          } catch {
            return [];
          }
        });
    } catch {
      return [];
    }
  }
}

const REPO = /^[\w.-]+\/[\w.-]+$/;

/** 読み込んだ設定を検証し、足りない項目を既定値で埋める */
export function normalizeConfig(raw: unknown): TwinConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const repos = Array.isArray(r.repos)
    ? r.repos
        .map((x: unknown) => String(x).trim())
        .filter((x: string) => REPO.test(x))
    : [];
  const num = (v: unknown, d: number) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d;
  const portRange =
    Array.isArray(r.preview?.port_range) && r.preview.port_range.length === 2
      ? r.preview.port_range.map(Number)
      : DEFAULT_CONFIG.preview.port_range;
  const appId =
    typeof r.agentApp?.appId === 'string' ? r.agentApp.appId.trim() : '';
  return {
    repos: [...new Set<string>(repos)],
    autonomy: ['assist', 'supervised', 'dark'].includes(r.autonomy)
      ? r.autonomy
      : DEFAULT_CONFIG.autonomy,
    defaults: {
      base_branch:
        typeof r.defaults?.base_branch === 'string'
          ? r.defaults.base_branch
          : DEFAULT_CONFIG.defaults.base_branch,
      branch_prefix:
        typeof r.defaults?.branch_prefix === 'string'
          ? r.defaults.branch_prefix
          : DEFAULT_CONFIG.defaults.branch_prefix,
    },
    claude: {
      model:
        typeof r.claude?.model === 'string' && r.claude.model
          ? r.claude.model
          : undefined,
      // 0 は「使わない」。既定値に戻すと、止めたつもりで費用が出る
      monthly_budget_usd:
        r.claude?.monthly_budget_usd === 0
          ? 0
          : num(
              r.claude?.monthly_budget_usd,
              DEFAULT_CONFIG.claude.monthly_budget_usd,
            ),
      run_budget_usd: num(
        r.claude?.run_budget_usd,
        DEFAULT_CONFIG.claude.run_budget_usd,
      ),
      max_turns: num(r.claude?.max_turns, DEFAULT_CONFIG.claude.max_turns),
    },
    preview: { port_range: [portRange[0], portRange[1]] as [number, number] },
    ...(appId ? { agentApp: { appId } } : {}),
  };
}
