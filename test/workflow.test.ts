import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TwinHome, normalizeConfig } from '../src/core/home';
import { DEFAULT_ROUTES } from '../src/core/domain';
import { matchesGlob } from '../src/core/landing';
import {
  DEFAULT_SENSITIVE_PATHS,
  parseWorkflow,
  renderTemplate,
} from '../src/core/workflow';

describe('WORKFLOW.md', () => {
  it('先頭に BOM があっても、front matter を読む', () => {
    const wf = parseWorkflow(
      '\uFEFF---\nhooks:\n  after_create: mise install\n---\n本文',
      'WORKFLOW.md',
    );
    expect(wf.hooks.after_create).toBe('mise install');
  });

  it('設定と本文を読み、未知のキーは無視する', () => {
    const wf = parseWorkflow(
      `---
hooks:
  after_create: mise install
review:
  max_rounds: 2
escalation:
  always: [merge_to_base, unknown_kind]
preview:
  command: pnpm dev --port $PORT
something_new: true
---
{{ ticket.title }} を進める`,
      'x',
    );
    expect(wf.hooks.after_create).toBe('mise install');
    expect(wf.review.max_rounds).toBe(2);
    expect(wf.escalation.always).toEqual(['merge_to_base']);
    expect(wf.preview).toEqual({
      command: 'pnpm dev --port $PORT',
      ready_path: '/',
    });
    expect(wf.template).toBe('{{ ticket.title }} を進める');
  });

  it('routes で feature から仕様を省いた手順も通る', () => {
    const wf = parseWorkflow(
      `---
routes:
  feature: [problem, solutions, selection, implementation, review, report]
---
本文`,
      'x',
    );
    expect(wf.warnings).toEqual([]);
    expect(wf.routes.feature).not.toContain('spec');
    expect(DEFAULT_ROUTES.feature).toContain('spec');
  });

  it('routes で種類ごとの手順を上書きできる（done は自動で付く）', () => {
    const wf = parseWorkflow(
      `---
routes:
  docs: [implementation, review]
  bug: [problem, solutions, implementation, review, report]
---
`,
      'x',
    );
    expect(wf.routes.docs).toEqual(['implementation', 'review', 'done']);
    expect(wf.routes.bug).toEqual([
      'problem',
      'solutions',
      'implementation',
      'review',
      'report',
      'done',
    ]);
    expect(wf.routes.feature).toEqual(DEFAULT_ROUTES.feature);
    expect(wf.warnings).toEqual([]);
  });

  it('未知のステージや、レビューの無い実装の手順は無視して、警告を残す', () => {
    const wf = parseWorkflow(
      `---
routes:
  docs: [implementation, report]
  bug: [problem, deploy, done]
  investigation: [problem, report]
---
`,
      'x',
    );
    expect(wf.routes.docs).toEqual(DEFAULT_ROUTES.docs);
    expect(wf.routes.bug).toEqual(DEFAULT_ROUTES.bug);
    expect(wf.routes.investigation).toEqual(['problem', 'report', 'done']);
    expect(wf.warnings).toHaveLength(2);
    expect(wf.warnings[0]).toContain('routes.bug');
    expect(wf.warnings[1]).toContain('routes.docs');
    expect(wf.ignoredRoutes.map((i) => i.kind)).toEqual(['bug', 'docs']);
    expect(wf.ignoredRoutes.every((i) => i.reason)).toBe(true);
  });

  it('テンプレートの未知の変数はエラー', async () => {
    await expect(
      renderTemplate('{{ ticket.title }}', { ticket: { title: 'A' } }),
    ).resolves.toBe('A');
    await expect(renderTemplate('{{ nope }}', {})).rejects.toThrow();
  });
});

describe('TWIN_HOME', () => {
  it('初回に config.yaml と profile.md を作り、設定を保存できる', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-home-'));
    const home = new TwinHome(dir);
    home.ensure();
    expect(fs.existsSync(path.join(dir, 'profile.md'))).toBe(true);
    const config = home.loadConfig();
    config.repos = [' n-seiji/team ', '', 'n-seiji/team'];
    home.saveConfig(config);
    expect(home.loadConfig().repos).toEqual(['n-seiji/team']);
  });

  it('壊れた設定は既定値で埋める', () => {
    const c = normalizeConfig({
      claude: { monthly_budget_usd: -1 },
      defaults: { base_branch: 'develop' },
    });
    expect(c.claude.monthly_budget_usd).toBe(100);
    expect(c.defaults.base_branch).toBe('develop');
  });

  it('月の上限の 0 は「使わない」として残す。1 回の上限の 0 は動けないので既定値にする', () => {
    const c = normalizeConfig({
      claude: { monthly_budget_usd: 0, run_budget_usd: 0 },
    });
    expect(c.claude.monthly_budget_usd).toBe(0);
    expect(c.claude.run_budget_usd).toBe(10);
  });
});

describe('WORKFLOW.md の merge', () => {
  it('何も書かなければ、既定の上限と、触れたら人が見るパスの一覧になる', () => {
    const { merge } = parseWorkflow('本文', 'x');
    expect(merge.max_lines).toBe(200);
    expect(merge.max_files).toBe(10);
    expect(merge.verify).toBeUndefined();
    expect(merge.sensitive_paths).toContain('src/core/guard.ts');
    expect(merge.sensitive_paths).toContain('**/migrations/**');
  });

  it.each([
    'src/core/tracker.ts',
    'src/core/workspace-checks.ts',
    'src/core/env.ts',
    'src/core/home.ts',
    'src/core/service.ts',
    'src/core/redact.ts',
    'src/main.ts',
    'src/main/secrets.ts',
    'src/preload.ts',
    '.mise.toml',
    'tools/mise.toml',
    'tsconfig.json',
    'tsconfig.build.json',
    'vitest.config.mts',
    'vite.renderer.config.mts',
    'forge.config.mts',
  ])('人が見る既定のパスに入っている: %s', (file) => {
    const { merge } = parseWorkflow('', 'x');
    expect(
      merge.sensitive_paths.some((pattern) => matchesGlob(file, pattern)),
    ).toBe(true);
  });

  it('上限、パスの一覧、確かめるコマンドを上書きできる。型が違うものは既定のまま', () => {
    const wf = parseWorkflow(
      `---
merge:
  max_lines: 50
  max_files: oops
  sensitive_paths: [infra/**]
  verify: mise run check
---
`,
      'x',
    );
    expect(wf.merge).toEqual({
      max_lines: 50,
      max_files: 10,
      sensitive_paths: [...DEFAULT_SENSITIVE_PATHS, 'infra/**'],
      verify: 'mise run check',
    });
  });

  it('sensitive_paths は既定に足すだけで、置き換えない（空にしても既定は残る）', () => {
    const add = parseWorkflow(
      '---\nmerge:\n  sensitive_paths: [infra/**]\n---\n',
      'x',
    );
    expect(add.merge.sensitive_paths).toContain('src/core/guard.ts');
    expect(add.merge.sensitive_paths).toContain('infra/**');
    const empty = parseWorkflow(
      '---\nmerge:\n  sensitive_paths: []\n---\n',
      'x',
    );
    expect(empty.merge.sensitive_paths).toEqual(DEFAULT_SENSITIVE_PATHS);
  });

  it.each(['.nan', '.inf', '-.inf', '0', '-5', '"200"'])(
    'max_lines と max_files は有限の正の数だけ。%s は既定にする',
    (v) => {
      const wf = parseWorkflow(
        `---\nmerge:\n  max_lines: ${v}\n  max_files: ${v}\n---\n`,
        'x',
      );
      expect(wf.merge.max_lines).toBe(200);
      expect(wf.merge.max_files).toBe(10);
    },
  );
});

it('不正な保存を断って元のファイルを保ち、補正済みの設定や小数は保存できる', () => {
  const home = new TwinHome(
    fs.mkdtempSync(path.join(os.tmpdir(), 'twin-save-')),
  );
  home.ensure();
  const config = normalizeConfig({
    repos: ['demo/app', 'demo/'],
    claude: { monthly_budget_usd: -1, run_budget_usd: 0 },
  });
  home.saveConfig(config);
  const before = fs.readFileSync(home.file('config.yaml'), 'utf8');
  expect(() =>
    home.saveConfig({ ...config, repos: ['demo/app', 'demo/'] }),
  ).toThrow('「demo/」');
  for (const invalid of [
    { monthly_budget_usd: -1 },
    { monthly_budget_usd: NaN },
    { run_budget_usd: 0 },
    { run_budget_usd: Infinity },
  ]) {
    expect(() =>
      home.saveConfig({ ...config, claude: { ...config.claude, ...invalid } }),
    ).toThrow();
  }
  expect(fs.readFileSync(home.file('config.yaml'), 'utf8')).toBe(before);
  config.claude.monthly_budget_usd = 0;
  config.claude.run_budget_usd = 0.125;
  home.saveConfig(config);
  expect(home.loadConfig()).toEqual(config);
});
