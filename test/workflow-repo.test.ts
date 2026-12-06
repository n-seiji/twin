import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseWorkflow } from '../src/core/workflow';

describe('このリポジトリの WORKFLOW.md', () => {
  it('読めて、マージ前の確認コマンドと作業用コピーの準備が入っている', () => {
    const wf = parseWorkflow(
      fs.readFileSync('WORKFLOW.md', 'utf8'),
      'WORKFLOW.md',
    );
    expect(wf.merge.verify).toContain('pnpm test');
    expect(wf.hooks.after_create).toBe('pnpm install');
    expect(wf.warnings ?? []).toEqual([]);
  });
});
