import { describe, expect, it } from 'vitest';
import { DEFAULT_WORKFLOW, parseWorkflow } from '../src/core/workflow';
import { editRoute } from '../src/core/workflow-edit';

const SAMPLE = `---
# 分身の設定
tracker:
  kind: github
  labels_prefix: 'twin:'
hooks:
  after_create: |
    mise install
  before_run: |
    git fetch origin
claude: # Symphony の codex の代わり
  allowed_tools: [Read, Write, Edit, Bash]
merge:
  max_lines: 200 # これを超えたら人が見る
  sensitive_paths: ['infra/**']
  verify: mise run check
routes: # 種類ごとの手順
  docs: [implementation, review, report] # 記載の修正
  bug: [problem, implementation, review, report]
---

プロンプト本文。{{ ticket.title }}

- 箇条書き  
  末尾に空白
`;

describe('editRoute（routes.<kind> だけを書き換える）', () => {
  it('既存の routes.<kind> だけが変わり、コメント・キーの順・ほかのキー・本文はそのまま', () => {
    const out = editRoute(SAMPLE, 'docs', ['report', 'done']);
    expect(out).toBe(
      SAMPLE.replace(
        'docs: [implementation, review, report] # 記載の修正',
        'docs: [report, done] # 記載の修正',
      ),
    );
  });

  it('routes が無いファイルには、routes を足すだけで、ほかは 1 文字も変えない', () => {
    const noRoutes = SAMPLE.replace(/routes:[\s\S]*?\n---/, '---');
    const out = editRoute(noRoutes, 'bug', ['problem', 'report', 'done']);
    expect(out.endsWith('\n---\n' + noRoutes.split('\n---\n')[1])).toBe(true);
    expect(out).toContain('routes:\n  bug: [problem, report, done]\n---');
    const wf = parseWorkflow(out, 'x');
    const base = parseWorkflow(noRoutes, 'x');
    expect(wf.routes.bug).toEqual(['problem', 'report', 'done']);
    expect({ ...wf, routes: base.routes }).toEqual(base);
  });

  it('ほかの種類の routes は変えない。読み込んだ結果も、変えた種類だけが違う', () => {
    const out = editRoute(SAMPLE, 'bug', ['problem', 'report', 'done']);
    const before = parseWorkflow(SAMPLE, 'x');
    const after = parseWorkflow(out, 'x');
    expect(after.routes).toEqual({
      ...before.routes,
      bug: ['problem', 'report', 'done'],
    });
    expect({ ...after, routes: before.routes }).toEqual(before);
  });

  it('このリポジトリの WORKFLOW.md のような、front matter が短いファイルも壊さない', () => {
    const text = `---\nhooks:\n  after_create: pnpm install\nmerge:\n  verify: pnpm test\n---\n\n本文\n`;
    const out = editRoute(text, 'docs', ['report', 'done']);
    expect(out).toBe(
      `---\nhooks:\n  after_create: pnpm install\nmerge:\n  verify: pnpm test\nroutes:\n  docs: [report, done]\n---\n\n本文\n`,
    );
  });

  it('ファイルが無ければ、routes だけのファイルを作る。読み込むと、その種類以外は既定のまま', () => {
    const out = editRoute(undefined, 'investigation', [
      'problem',
      'solutions',
      'report',
      'done',
    ]);
    expect(out).toBe(
      '---\nroutes:\n  investigation: [problem, solutions, report, done]\n---\n',
    );
    const wf = parseWorkflow(out, 'WORKFLOW.md');
    expect(wf.warnings).toEqual([]);
    expect({
      ...wf,
      routes: DEFAULT_WORKFLOW.routes,
      source: DEFAULT_WORKFLOW.source,
    }).toEqual(DEFAULT_WORKFLOW);
    expect(wf.routes).toEqual({
      ...DEFAULT_WORKFLOW.routes,
      investigation: ['problem', 'solutions', 'report', 'done'],
    });
  });

  it('front matter が無いファイルは、本文をそのまま残して先頭に足す', () => {
    const out = editRoute('本文だけ\n', 'docs', ['report', 'done']);
    expect(out).toBe('---\nroutes:\n  docs: [report, done]\n---\n本文だけ\n');
    expect(parseWorkflow(out, 'x').template).toBe('本文だけ');
  });

  it('BOM と CRLF を保つ', () => {
    const crlf = '\uFEFF' + SAMPLE.replace(/\n/g, '\r\n');
    const out = editRoute(crlf, 'docs', ['report', 'done']);
    expect(out).toBe(
      crlf.replace(
        'docs: [implementation, review, report] # 記載の修正',
        'docs: [report, done] # 記載の修正',
      ),
    );
  });

  it('閉じていない front matter、キーと値でない routes は、書かずに断る', () => {
    expect(() =>
      editRoute('---\nhooks: {}\n本文', 'docs', ['report', 'done']),
    ).toThrow('閉じていない');
    expect(() =>
      editRoute('---\nroutes: 3\n---\n', 'docs', ['report', 'done']),
    ).toThrow('routes');
    expect(() =>
      editRoute('---\n[1, 2]\n---\n', 'docs', ['report', 'done']),
    ).toThrow('キーと値');
  });

  it('routes はあるが、その種類が無ければ、routes の最後の行の下に 1 行足すだけ', () => {
    const out = editRoute(SAMPLE, 'feature', [
      'problem',
      'implementation',
      'review',
      'done',
    ]);
    expect(out).toBe(
      SAMPLE.replace(
        '  bug: [problem, implementation, review, report]\n',
        '  bug: [problem, implementation, review, report]\n  feature: [problem, implementation, review, done]\n',
      ),
    );
  });

  it('ブロック形式の既存の値は、その範囲だけを置き換える', () => {
    const block =
      '---\nroutes:\n  docs:\n    - implementation\n    - review\n  bug: [problem, implementation, review]\nhooks:\n  before_run: x\n---\n本文\n';
    const out = editRoute(block, 'docs', ['report', 'done']);
    expect(parseWorkflow(out, 'x').routes.docs).toEqual(['report', 'done']);
    expect(
      out.endsWith(
        '  bug: [problem, implementation, review]\nhooks:\n  before_run: x\n---\n本文\n',
      ),
    ).toBe(true);
  });

  it('flow 形式の routes は、組み直す（コメントは残り、ほかの値は変わらない）', () => {
    const flow =
      '---\nroutes: {docs: [implementation, review, report]} # 手順\nhooks:\n  before_run: x\n---\n本文\n';
    const out = editRoute(flow, 'docs', ['report', 'done']);
    expect(out).toContain('# 手順');
    const wf = parseWorkflow(out, 'x');
    expect(wf.routes.docs).toEqual(['report', 'done']);
    expect(wf.hooks.before_run).toBe('x');
    expect(wf.template).toBe('本文');
  });

  it('最後の値がブロック形式でも、足す 1 行は routes の中に入る', () => {
    const block =
      '---\nroutes:\n  bug:\n    - problem\n    - implementation\n    - review\nhooks:\n  before_run: x\n---\n本文\n';
    const out = editRoute(block, 'docs', ['report', 'done']);
    expect(out).toBe(
      '---\nroutes:\n  bug:\n    - problem\n    - implementation\n    - review\n  docs: [report, done]\nhooks:\n  before_run: x\n---\n本文\n',
    );
  });
});
