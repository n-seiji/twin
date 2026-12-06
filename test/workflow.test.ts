import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TwinHome, normalizeConfig } from '../src/core/home';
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
