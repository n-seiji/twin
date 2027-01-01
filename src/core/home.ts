import { REPO, validateConfigSave } from '../shared/config-save';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { replaceFile, saveFile, writeAdvice } from './atomic-file';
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

export class ConfigError extends Error {}

class ConfigReadError extends ConfigError {
  constructor(
    file: string,
    reason: string,
    fix = '設定ファイルを直し、「GitHub から読み直す」を押してください。',
  ) {
    super(path.resolve(file) + ' を読み込めません（' + reason + '）。' + fix);
  }
}

function configText(config: TwinConfig): string {
  return (
    '# twin の設定（仕様書 5.2）。秘密の値（API キーなど）は書かない\n' +
    YAML.stringify(normalizeConfig(config))
  );
}

function readConfig(text: string, file: string): TwinConfig {
  const invalid = (reason: string) => new ConfigReadError(file, reason);
  // YAML の例外と警告には設定の原文が入る。画面にもログにも渡さない。
  const doc = YAML.parseDocument(text, {
    logLevel: 'silent',
    intAsBigInt: true,
  });
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem) {
    const line = problem.linePos?.[0]?.line;
    throw invalid(
      line
        ? 'YAML の ' + line + ' 行目付近に誤りがあります'
        : 'YAML に誤りがあります',
    );
  }
  // 引用符のない App ID は Number にすると下の桁を失う。
  const raw = doc.toJS({
    reviver(key, value) {
      if (typeof value !== 'bigint') return value;
      return key === 'appId' ? String(value) : Number(value);
    },
  });
  if (raw == null) throw invalid('設定が空です');
  if (typeof raw !== 'object' || Array.isArray(raw))
    throw invalid('設定は YAML のマッピングで書いてください');
  for (const key of ['defaults', 'claude', 'preview', 'agentApp']) {
    const section = raw[key];
    if (
      key in raw &&
      (!section || typeof section !== 'object' || Array.isArray(section))
    )
      throw invalid(key + ' の指定が正しくありません');
  }
  if ('repos' in raw) {
    if (!Array.isArray(raw.repos))
      throw invalid('repos は owner/repo の一覧で指定してください');
    const index = raw.repos.findIndex(
      (r: unknown) => typeof r !== 'string' || !REPO.test(r.trim()),
    );
    if (index !== -1)
      throw invalid(
        'repos の ' + (index + 1) + ' 番目を owner/repo で指定してください',
      );
  }
  const base = raw.defaults?.base_branch;
  if (base !== undefined && (typeof base !== 'string' || !base.trim()))
    throw invalid('defaults.base_branch にブランチ名を指定してください');
  const prefix = raw.defaults?.branch_prefix;
  if (prefix != null && typeof prefix !== 'string')
    throw invalid('defaults.branch_prefix は文字列で指定してください');
  const id = raw.agentApp?.appId;
  if (id !== undefined && typeof id !== 'string')
    throw invalid('agentApp.appId は文字列か整数で指定してください');
  const model = raw.claude?.model;
  if (model != null && typeof model !== 'string')
    throw invalid('claude.model は文字列で指定してください');
  const ports = raw.preview?.port_range;
  if (
    ports !== undefined &&
    (!Array.isArray(ports) ||
      ports.length !== 2 ||
      !ports.every(Number.isFinite))
  )
    throw invalid('preview.port_range は 2 つの数値で指定してください');
  const config = normalizeConfig(raw);
  if ('autonomy' in raw && raw.autonomy !== config.autonomy)
    throw invalid('autonomy の指定が正しくありません');
  if ('claude' in raw) {
    for (const key of [
      'monthly_budget_usd',
      'run_budget_usd',
      'max_turns',
    ] as const)
      if (key in raw.claude && raw.claude[key] !== config.claude[key])
        throw invalid('claude.' + key + ' の数値が正しくありません');
  }
  return config;
}

export class TwinHome {
  constructor(readonly dir: string) {}

  file(...parts: string[]): string {
    return path.join(this.dir, ...parts);
  }

  private startupError?: ConfigError;

  get startupProblem(): string | undefined {
    return this.startupError?.message;
  }

  ensure(): void {
    let target = this.dir;
    try {
      for (const sub of ['', 'logs', 'state']) {
        target = this.file(sub);
        fs.mkdirSync(target, { recursive: true });
      }
      for (const [name, contents] of [
        ['config.yaml', () => configText(DEFAULT_CONFIG)],
        ['profile.md', () => PROFILE_TEMPLATE],
        [DEFINITIONS_FILE, defaultDefinitionsText],
      ] as const) {
        target = this.file(name);
        if (fs.lstatSync(target, { throwIfNoEntry: false })) continue;
        try {
          replaceFile(target, contents(), { exclusive: true });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
      }
    } catch (error) {
      const { code, syscall } = error as NodeJS.ErrnoException;
      const what = syscall === 'mkdir' ? 'フォルダ' : '初期ファイル';
      if (!this.startupError)
        console.error('初期設定の準備に失敗しました', target, code);
      this.startupError = new ConfigError(
        what +
          '「' +
          path.resolve(target) +
          '」を作成できません。' +
          writeAdvice(code, '親フォルダ') +
          'その後「GitHub から読み直す」を押してください。',
      );
      return;
    }
    this.startupError = undefined;
  }

  loadConfig(): TwinConfig {
    // 起動時の準備が完了していない間だけ再試行する。起動後に消した設定は作り直さない。
    if (this.startupError) this.ensure();
    if (this.startupError) throw this.startupError;
    const file = this.file('config.yaml');
    let data: Buffer;
    try {
      data = fs.readFileSync(file);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT')
        throw new ConfigReadError(
          file,
          'ファイルがありません',
          'ファイルを戻して「GitHub から読み直す」を押すか、twin を開き直して初期設定から始めてください。',
        );
      throw new ConfigReadError(file, code ?? 'ファイルを開けません');
    }
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch {
      throw new ConfigReadError(file, 'UTF-8 として読めません');
    }
    try {
      return readConfig(text, file);
    } catch (error) {
      if (error instanceof ConfigError) throw error;
      throw new ConfigReadError(file, 'YAML に誤りがあります');
    }
  }

  saveConfig(config: TwinConfig): void {
    this.loadConfig();
    validateConfigSave(config);
    const text = configText(config);
    saveFile('設定（config.yaml）', () =>
      replaceFile(this.file('config.yaml'), text),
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

  readRecords(
    name: string,
    strict: boolean,
    impact = 'このファイルの記録は変更していません。',
  ): string {
    const file = this.file(name);
    try {
      return fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (!strict || (error as NodeJS.ErrnoException).code === 'ENOENT')
        return '';
      throw new Error(
        file +
          ' を読めなかったため、' +
          impact +
          'ファイルとフォルダの読み取り権限を確認してください。',
      );
    }
  }

  appendJsonl(
    name: string,
    record: unknown,
    atomic?: { what: string; impact: string },
  ): void {
    if (atomic) {
      const file = this.file(name);
      const before = this.readRecords(name, true);
      const separator = before && !before.endsWith('\n') ? '\n' : '';
      saveFile(
        atomic.what,
        () =>
          replaceFile(
            file,
            before + separator + JSON.stringify(record) + '\n',
            { create: true },
          ),
        { file, impact: atomic.impact },
      );
      return;
    }
    // ログには道具の引数や発言が入るので、本人だけが読めるようにして作る
    fs.appendFileSync(this.file(name), JSON.stringify(record) + '\n', {
      mode: 0o600,
    });
  }

  /** 行を読んで、変えたものを一時ファイルに書いてから置き換える（書き換えの途中で壊れないように） */
  rewriteJsonl<T>(name: string, change: (rows: T[]) => T[]): void {
    const file = this.file(name);
    const contents = change(this.readJsonl<T>(name))
      .map((r) => JSON.stringify(r) + '\n')
      .join('');
    replaceFile(file, contents, { create: true });
  }

  readJsonl<T>(name: string, { strict = false } = {}): T[] {
    return parseJsonl<T>(this.readRecords(name, strict));
  }
}

export function parseJsonl<T>(text: string): T[] {
  return text
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as T];
      } catch {
        return [];
      }
    });
}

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
