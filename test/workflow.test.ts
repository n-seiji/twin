import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TwinHome, normalizeConfig } from '../src/core/home';
import { DEFAULT_ROUTES } from '../src/core/domain';
import { parseWorkflow, renderTemplate } from '../src/core/workflow';

describe('WORKFLOW.md', () => {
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
    config.repos = ['n-seiji/team', 'not a repo', 'n-seiji/team'];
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
      sensitive_paths: ['infra/**'],
      verify: 'mise run check',
    });
  });
});
